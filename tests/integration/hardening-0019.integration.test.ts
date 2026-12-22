import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { loadEnv } from '../../packages/config/src/index.js';
import { createApp } from '../../apps/api/src/app.js';
import { LocalArtifactStore } from '../../packages/browser/src/index.js';
import { encryptJson, sha256Buffer } from '../../packages/security/src/index.js';
import {
  computeNextUtcDigestTime,
  processNotificationOutbox,
} from '../../apps/worker/src/notifier.js';

describe('Migration 0019 Hardening Integration Suite (real Postgres)', () => {
  let ctx: IntegrationContext;
  let artifacts: LocalArtifactStore;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    artifacts = new LocalArtifactStore(join(tmpdir(), `lg-it-0019-${Date.now()}`));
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
    return { app, server, base: `http://127.0.0.1:${port}`, env };
  }

  async function signupAndLogin(base: string, email: string) {
    const password = 'StrongPassword123!';
    const signupRes = await fetch(`${base}/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, displayName: 'Owner' }),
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

  it('1, 2, 3, 5: channels digest_enabled grants, billing profile clear/hydrate, 404 on missing preview, and run-all batch quota', async () => {
    const { server, base } = await createTestServer();
    try {
      const auth = await signupAndLogin(base, 'owner0019@example.com');
      const wsRes = await fetch(`${base}/v1/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
        body: JSON.stringify({ name: 'WS 0019', slug: `ws19-${Date.now()}`, timezone: 'UTC' }),
      });
      expect(wsRes.status).toBe(201);
      const wsId = ((await wsRes.json()) as { data: { id: string } }).data.id;

      // 1. Channels with digestEnabled: true under ra_dashboard + ciphertext still denied
      const chCreateRes = await fetch(`${base}/v1/workspaces/${wsId}/channels`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
        body: JSON.stringify({
          kind: 'email',
          name: 'Daily Digest',
          email: 'alerts@example.com',
          digestEnabled: true,
        }),
      });
      expect(chCreateRes.status).toBe(201);
      const chCreated = ((await chCreateRes.json()) as { data: { digest_enabled: boolean } }).data;
      expect(chCreated.digest_enabled).toBe(true);

      const chListRes = await fetch(`${base}/v1/workspaces/${wsId}/channels`, {
        headers: { cookie: auth.cookie },
      });
      expect(chListRes.status).toBe(200);
      const chList = ((await chListRes.json()) as { data: Array<{ digest_enabled: boolean }> }).data;
      expect(chList[0]?.digest_enabled).toBe(true);

      await expect(
        ctx.withWorkspace(
          ctx.apiPool,
          wsId,
          (c) => c.query('SELECT config_ciphertext FROM app.channels WHERE workspace_id = $1', [wsId]),
          auth.userId,
        ),
      ).rejects.toThrow(/permission denied/i);

      // 2. Billing profile save, hydrate, and clear gstin: null
      const bpSave = await fetch(`${base}/v1/workspaces/${wsId}/billing/profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
        body: JSON.stringify({ gstin: '27AAPFU0939F1ZV', billingState: 'Maharashtra' }),
      });
      expect(bpSave.status).toBe(200);

      const billGet1 = await fetch(`${base}/v1/workspaces/${wsId}/billing`, {
        headers: { cookie: auth.cookie },
      });
      const billJson1 = (await billGet1.json()) as {
        data: { gstin: string | null; billingState: string | null };
      };
      expect(billJson1.data.gstin).toBe('27AAPFU0939F1ZV');
      expect(billJson1.data.billingState).toBe('Maharashtra');

      const bpClear = await fetch(`${base}/v1/workspaces/${wsId}/billing/profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
        body: JSON.stringify({ gstin: null, billingState: 'Karnataka' }),
      });
      expect(bpClear.status).toBe(200);

      const billGet2 = await fetch(`${base}/v1/workspaces/${wsId}/billing`, {
        headers: { cookie: auth.cookie },
      });
      const billJson2 = (await billGet2.json()) as {
        data: { gstin: string | null; billingState: string | null };
      };
      expect(billJson2.data.gstin).toBeNull();
      expect(billJson2.data.billingState).toBe('Karnataka');

      // 3. Public audit preview returns 404 (not 500) when underlying artifact file is missing
      const missingTok = 'pub-missing-0019';
      const missingAuditId = randomUUID();
      await ctx.adminPool.query(
        `INSERT INTO public_audit.audits (id, token_hash, target_url, status, summary, expires_at)
         VALUES ($1, $2, 'https://example.com', 'completed', $3::jsonb, now() + interval '1 day')`,
        [
          missingAuditId,
          sha256Buffer(missingTok),
          JSON.stringify({ previews: { desktop: `public-audits/${missingAuditId}/desktop.jpg` } }),
        ],
      );
      const previewMissingRes = await fetch(`${base}/v1/public-audits/${missingTok}/preview/desktop`);
      expect(previewMissingRes.status).toBe(404);

      // 5. run-all rejects with 429 when manual_today + enabledPages > maxManualRunsPerDay (10 for starter)
      const projRes = await fetch(`${base}/v1/workspaces/${wsId}/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
        body: JSON.stringify({ name: 'Quota Proj', siteOrigin: 'https://example.com' }),
      });
      const projId = ((await projRes.json()) as { data: { id: string } }).data.id;

      const p1 = await ctx.seedPage(wsId, projId, auth.userId, { url: 'https://example.com/1' });
      await ctx.seedPage(wsId, projId, auth.userId, { url: 'https://example.com/2' });
      await ctx.seedPage(wsId, projId, auth.userId, { url: 'https://example.com/3' });
      // Seed 8 manual check_runs today -> 8 + 3 = 11 > 10 (starter maxManualRunsPerDay)
      for (let i = 0; i < 8; i += 1) {
        await ctx.adminPool.query(
          `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
           VALUES ($1, $2, 'passed', 'manual')`,
          [wsId, p1.id],
        );
      }

      const runAllRes = await fetch(`${base}/v1/workspaces/${wsId}/projects/${projId}/run-all`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
      });
      expect(runAllRes.status).toBe(429);
    } finally {
      server.close();
    }
  });

  it('4. computeNextUtcDigestTime and digest deferral preserve attempts and deliver after waking up', async () => {
    const beforeEight = computeNextUtcDigestTime(new Date('2026-12-22T02:15:00.000Z'));
    expect(beforeEight.toISOString()).toBe('2026-12-22T08:00:00.000Z');

    const atEight = computeNextUtcDigestTime(new Date('2026-12-22T08:00:00.000Z'));
    expect(atEight.toISOString()).toBe('2026-12-23T08:00:00.000Z');

    const afterEight = computeNextUtcDigestTime(new Date('2026-12-22T14:30:00.000Z'));
    expect(afterEight.toISOString()).toBe('2026-12-23T08:00:00.000Z');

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
      EMAIL_PROVIDER: 'console',
    });

    const user = await ctx.seedUser();
    const ws = await ctx.seedWorkspace({ ownerId: user.id });
    const proj = await ctx.seedProject(ws.id);
    const page = await ctx.seedPage(ws.id, proj.id, user.id);
    const runId = randomUUID();
    await ctx.adminPool.query(
      `INSERT INTO app.check_runs (id, workspace_id, page_id, status, trigger_source)
       VALUES ($1, $2, $3, 'regression', 'manual')`,
      [runId, ws.id, page.id],
    );
    const incId = randomUUID();
    await ctx.adminPool.query(
      `INSERT INTO app.incidents (id, workspace_id, page_id, first_run_id, latest_run_id, status, severity, title, summary, fingerprint)
       VALUES ($1, $2, $3, $4, $4, 'open', 'high', 'Digest Test', 'Summary', 'fp-digest-1')`,
      [incId, ws.id, page.id, runId],
    );

    const enc = encryptJson(
      { email: 'digest@example.com' },
      env.CHANNEL_ENCRYPTION_KEY_V1,
      `jobwatch:channel-config:v1:${ws.id}`,
      1,
    );
    const chId = randomUUID();
    await ctx.adminPool.query(
      `INSERT INTO app.channels (id, workspace_id, kind, name, config_ciphertext, config_nonce, config_key_version, digest_enabled)
       VALUES ($1, $2, 'email', 'Digest Email', $3, $4, 1, true)`,
      [chId, ws.id, enc.ciphertext, enc.nonce],
    );

    const notifId = randomUUID();
    await ctx.adminPool.query(
      `INSERT INTO app.notifications (id, workspace_id, incident_id, channel_id, payload, idempotency_key)
       VALUES ($1, $2, $3, $4, '{"title":"Regression"}'::jsonb, 'idem-dig-1')`,
      [notifId, ws.id, incId, chId],
    );

    const utcHour = new Date().getUTCHours();
    const sent1 = await processNotificationOutbox(ctx.workerPool, env);
    if (utcHour !== 8) {
      expect(sent1).toBe(0);
      const afterDefer = await ctx.adminPool.query<{
        status: string;
        attempts: number;
        payload: { digestDeferred?: boolean };
      }>('SELECT status, attempts, payload FROM app.notifications WHERE id = $1', [notifId]);
      expect(afterDefer.rows[0]?.status).toBe('retry');
      expect(afterDefer.rows[0]?.attempts).toBe(0);
      expect(afterDefer.rows[0]?.payload.digestDeferred).toBe(true);

      // Simulate waking up at the scheduled digest time
      await ctx.adminPool.query(
        `UPDATE app.notifications SET next_attempt_at = now() - interval '1 second' WHERE id = $1`,
        [notifId],
      );
      const sent2 = await processNotificationOutbox(ctx.workerPool, env);
      expect(sent2).toBe(1);
    } else {
      expect(sent1).toBe(1);
    }
  });
});
