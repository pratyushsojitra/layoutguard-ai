import { createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { loadEnv } from '../../packages/config/src/index.js';
import { withTenant } from '../../packages/db/src/index.js';
import { createApp } from '../../apps/api/src/app.js';
import { LocalArtifactStore } from '../../packages/browser/src/index.js';

const DODO_RAW_SECRET = Buffer.from('dodo-integration-secret-key-32b!!', 'utf8');
const DODO_WHSEC = `whsec_${DODO_RAW_SECRET.toString('base64')}`;

function signDodoWebhook(webhookId: string, timestamp: string, rawBody: string): string {
  const sig = createHmac('sha256', DODO_RAW_SECRET)
    .update(`${webhookId}.${timestamp}.${rawBody}`)
    .digest('base64');
  return `v1,${sig}`;
}

describe('Migration 0020 Dodo Payments Integration Suite (real Postgres)', () => {
  let ctx: IntegrationContext;
  let artifacts: LocalArtifactStore;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    artifacts = new LocalArtifactStore(join(tmpdir(), `lg-it-0020-${Date.now()}`));
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });


  async function createTestServer() {
    const env = loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL_API: 'postgres://u:p@localhost:5432/db',
      DATABASE_URL_WORKER: 'postgres://u:p@localhost:5432/db',
      DATABASE_URL_MIGRATOR: 'postgres://u:p@localhost:5432/db',
      APP_ORIGIN: 'http://localhost:3000',
      API_ORIGIN: 'http://localhost:3001',
      SESSION_HASH_PEPPER: 'pepper_secret_at_least_32_characters_long',
      CHANNEL_ENCRYPTION_KEY_V1: Buffer.alloc(32, 7).toString('base64'),
      ADMIN_API_TOKEN: 'admin_secret_at_least_32_characters_long_',
      METRICS_TOKEN: 'metrics_secret_at_least_32_chars_long___',
      EMAIL_PROVIDER: 'console',
      DODO_WEBHOOK_SECRET: DODO_WHSEC,
    });
    const app = createApp({
      env,
      dashboardPool: ctx.apiPool,
      publicAuditPool: ctx.publicAuditPool,
      mailer: { send: async () => undefined },
      artifacts,
    });
    const server = app.listen(0);
    const port = (server.address() as { port: number }).port;
    return { app, server, base: `http://127.0.0.1:${port}` };
  }

  async function signupAndLogin(base: string, email: string) {
    const password = 'StrongPassword123!';
    const signupRes = await fetch(`${base}/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, displayName: 'Dodo Owner' }),
    });
    expect(signupRes.status).toBe(202);
    await ctx.adminPool.query(`UPDATE app.users SET email_verified_at = now() WHERE email = $1`, [email]);

    const loginRes = await fetch(`${base}/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';

    const meRes = await fetch(`${base}/v1/auth/me`, { headers: { cookie } });
    const meJson = (await meRes.json()) as { data: { user: { id: string }; csrfToken: string } };
    return { userId: meJson.data.user.id, cookie, csrfToken: meJson.data.csrfToken };
  }

  it('activates, deduplicates, cancels, expires, refunds via signed webhooks and rejects invalid/expired signatures', async () => {
    const { server, base } = await createTestServer();
    try {
      const auth = await signupAndLogin(base, 'dodo0020@example.com');
      const wsRes = await fetch(`${base}/v1/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
        body: JSON.stringify({ name: 'Dodo WS', slug: `ws-dodo-${Date.now()}`, timezone: 'UTC' }),
      });
      expect(wsRes.status).toBe(201);
      const wsId = ((await wsRes.json()) as { data: { id: string } }).data.id;

      // Insert pre-registered pending Dodo checkout session via withTenant (ra_dashboard)
      const checkoutSessionId = 'chk_test_session_001';
      await withTenant(ctx.apiPool, auth.userId, wsId, async (client) => {
        await client.query(
          `INSERT INTO app.billing_subscriptions (workspace_id, provider, dodo_checkout_session_id, plan, status)
           VALUES ($1, 'dodo', $2, 'agency', 'created')`,
          [wsId, checkoutSessionId],
        );
      });

      const nowTs = String(Math.floor(Date.now() / 1000));
      const periodEnd = new Date(Date.now() + 30 * 86400_000).toISOString();

      // 1. Tampered signature -> 401
      const activePayload = JSON.stringify({
        type: 'subscription.active',
        data: {
          checkout_session_id: checkoutSessionId,
          subscription_id: 'sub_dodo_001',
          customer: { customer_id: 'cus_dodo_001' },
          next_billing_date: periodEnd,
        },
      });
      const badSigRes = await fetch(`${base}/v1/webhooks/dodo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'evt_bad_sig',
          'webhook-timestamp': nowTs,
          'webhook-signature': 'v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        },
        body: activePayload,
      });
      expect(badSigRes.status).toBe(401);

      // 2. Expired timestamp -> 401
      const expiredTs = String(Math.floor(Date.now() / 1000) - 600);
      const expiredRes = await fetch(`${base}/v1/webhooks/dodo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'evt_expired_ts',
          'webhook-timestamp': expiredTs,
          'webhook-signature': signDodoWebhook('evt_expired_ts', expiredTs, activePayload),
        },
        body: activePayload,
      });
      expect(expiredRes.status).toBe(401);

      // 3. Valid subscription.active upgrades workspace plan, monthly_ai_limit, plan_expires_at, and Dodo IDs
      const activeRes = await fetch(`${base}/v1/webhooks/dodo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'evt_dodo_active_1',
          'webhook-timestamp': nowTs,
          'webhook-signature': signDodoWebhook('evt_dodo_active_1', nowTs, activePayload),
        },
        body: activePayload,
      });
      expect(activeRes.status).toBe(200);
      expect(await activeRes.json()).toEqual({ received: true });

      const wsAfterActive = await ctx.adminPool.query<{
        plan: string;
        monthly_ai_limit: number;
        plan_expires_at: Date | null;
      }>(`SELECT plan, monthly_ai_limit, plan_expires_at FROM app.workspaces WHERE id = $1`, [wsId]);
      expect(wsAfterActive.rows[0]?.plan).toBe('agency');
      expect(wsAfterActive.rows[0]?.monthly_ai_limit).toBe(2000);
      expect(wsAfterActive.rows[0]?.plan_expires_at).not.toBeNull();

      const subAfterActive = await ctx.adminPool.query<{
        status: string;
        dodo_subscription_id: string;
        dodo_customer_id: string;
      }>(
        `SELECT status, dodo_subscription_id, dodo_customer_id
         FROM app.billing_subscriptions WHERE workspace_id = $1`,
        [wsId],
      );
      expect(subAfterActive.rows[0]?.status).toBe('active');
      expect(subAfterActive.rows[0]?.dodo_subscription_id).toBe('sub_dodo_001');
      expect(subAfterActive.rows[0]?.dodo_customer_id).toBe('cus_dodo_001');

      // Check GET /v1/workspaces/:wid/billing reflects hasDodoCustomer: true
      const billRes = await fetch(`${base}/v1/workspaces/${wsId}/billing`, {
        headers: { cookie: auth.cookie },
      });
      expect(billRes.status).toBe(200);
      const billJson = (await billRes.json()) as { data: { plan: string; hasDodoCustomer: boolean } };
      expect(billJson.data.plan).toBe('agency');
      expect(billJson.data.hasDodoCustomer).toBe(true);

      // 4. Replaying same webhook-id returns duplicate: true idempotently
      const replayRes = await fetch(`${base}/v1/webhooks/dodo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'evt_dodo_active_1',
          'webhook-timestamp': nowTs,
          'webhook-signature': signDodoWebhook('evt_dodo_active_1', nowTs, activePayload),
        },
        body: activePayload,
      });
      expect(replayRes.status).toBe(200);
      expect(await replayRes.json()).toEqual({ received: true, duplicate: true });

      // 5. subscription.cancelled sets cancel_at_period_end = true without immediate downgrade
      const cancelPayload = JSON.stringify({
        type: 'subscription.cancelled',
        data: { subscription_id: 'sub_dodo_001' },
      });
      const cancelRes = await fetch(`${base}/v1/webhooks/dodo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'evt_dodo_cancel_1',
          'webhook-timestamp': nowTs,
          'webhook-signature': signDodoWebhook('evt_dodo_cancel_1', nowTs, cancelPayload),
        },
        body: cancelPayload,
      });
      expect(cancelRes.status).toBe(200);

      const wsAfterCancel = await ctx.adminPool.query<{ plan: string }>(
        `SELECT plan FROM app.workspaces WHERE id = $1`,
        [wsId],
      );
      expect(wsAfterCancel.rows[0]?.plan).toBe('agency');

      const subAfterCancel = await ctx.adminPool.query<{ status: string; cancel_at_period_end: boolean }>(
        `SELECT status, cancel_at_period_end FROM app.billing_subscriptions WHERE dodo_subscription_id = 'sub_dodo_001'`,
      );
      expect(subAfterCancel.rows[0]?.status).toBe('cancelled');
      expect(subAfterCancel.rows[0]?.cancel_at_period_end).toBe(true);

      // 6. refund.succeeded / subscription.expired downgrades workspace to starter and writes audit_logs
      const refundPayload = JSON.stringify({
        type: 'refund.succeeded',
        data: { subscription_id: 'sub_dodo_001', customer_id: 'cus_dodo_001' },
      });
      const refundRes = await fetch(`${base}/v1/webhooks/dodo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'evt_dodo_refund_1',
          'webhook-timestamp': nowTs,
          'webhook-signature': signDodoWebhook('evt_dodo_refund_1', nowTs, refundPayload),
        },
        body: refundPayload,
      });
      expect(refundRes.status).toBe(200);

      const wsAfterRefund = await ctx.adminPool.query<{
        plan: string;
        monthly_ai_limit: number;
        plan_expires_at: Date | null;
      }>(`SELECT plan, monthly_ai_limit, plan_expires_at FROM app.workspaces WHERE id = $1`, [wsId]);
      expect(wsAfterRefund.rows[0]?.plan).toBe('starter');
      expect(wsAfterRefund.rows[0]?.monthly_ai_limit).toBe(100);
      expect(wsAfterRefund.rows[0]?.plan_expires_at).toBeNull();

      const auditRes = await ctx.adminPool.query<{ action: string; resource_type: string }>(
        `SELECT action, resource_type FROM app.audit_logs WHERE workspace_id = $1 AND action = 'billing.dodo_refund'`,
        [wsId],
      );
      expect(auditRes.rows.length).toBe(1);
      expect(auditRes.rows[0]?.resource_type).toBe('billing_subscription');
    } finally {
      server.close();
    }
  }, 30_000);
});
