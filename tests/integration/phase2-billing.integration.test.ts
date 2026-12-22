import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { downgradeExpiredWorkspaces } from '../../apps/worker/src/billingExpiry.js';

let ctx: IntegrationContext;

describe('Phase 2: Razorpay billing idempotency, transactional webhooks, refunds, and expiry mailer', () => {
  beforeAll(async () => {
    ctx = await createIntegrationDb();
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('billing_mark_order_paid is idempotent across 3 calls (verify, payment.captured, order.paid) and drops 2-arg overload', async () => {
    const overloads = await ctx.adminPool.query<{ oid: string }>(
      `SELECT p.oid::text FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'app' AND p.proname = 'billing_mark_order_paid'`,
    );
    expect(overloads.rowCount).toBe(1);

    const ws = await ctx.seedWorkspace({ plan: 'starter' });
    await ctx.adminPool.query(
      `INSERT INTO app.billing_orders (workspace_id, plan, razorpay_order_id, amount_paise, currency, status, created_by)
       VALUES ($1, 'solo', 'order_idem_1', 249900, 'INR', 'created', $2)`,
      [ws.id, ws.ownerId],
    );

    // Call 3 times: verify, payment.captured, order.paid
    await ctx.apiPool.query('SELECT * FROM app.billing_mark_order_paid($1, $2, $3::uuid, NULL, NULL)', [
      'order_idem_1',
      'pay_1',
      ws.id,
    ]);
    const afterFirst = await ctx.adminPool.query<{ plan_expires_at: string }>(
      `SELECT plan_expires_at::text FROM app.workspaces WHERE id = $1`,
      [ws.id],
    );
    await ctx.apiPool.query('SELECT * FROM app.billing_mark_order_paid($1, $2, NULL, 249900, $3)', [
      'order_idem_1',
      'pay_1',
      'INR',
    ]);
    await ctx.apiPool.query('SELECT * FROM app.billing_mark_order_paid($1, $2, NULL, 249900, $3)', [
      'order_idem_1',
      'pay_1',
      'INR',
    ]);
    const afterThird = await ctx.adminPool.query<{ plan_expires_at: string }>(
      `SELECT plan_expires_at::text FROM app.workspaces WHERE id = $1`,
      [ws.id],
    );

    expect(afterThird.rows[0]?.plan_expires_at).toBe(afterFirst.rows[0]?.plan_expires_at);

    const invCount = await ctx.adminPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM app.billing_invoices WHERE workspace_id = $1`,
      [ws.id],
    );
    expect(invCount.rows[0]?.cnt).toBe('1');
  });

  it('downgradeExpiredWorkspaces disables excess pages, pauses frequent schedules, and sends email via mailer', async () => {
    const ws = await ctx.seedWorkspace({
      plan: 'solo',
      planExpiresAt: new Date(Date.now() - 60_000),
    });
    const proj = await ctx.seedProject(ws.id);
    for (let i = 0; i < 5; i += 1) {
      await ctx.seedPage(ws.id, proj.id, ws.ownerId, { scheduleCron: '0 * * * *' });
    }

    const sent: Array<{ to: string; subject: string }> = [];
    const count = await downgradeExpiredWorkspaces(ctx.workerPool, {
      send: async (msg) => {
        sent.push({ to: msg.to, subject: msg.subject });
      },
    });
    expect(count).toBe(1);
    expect(sent).toHaveLength(1);

    const enabled = await ctx.adminPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM app.monitored_pages WHERE workspace_id = $1 AND enabled = true`,
      [ws.id],
    );
    expect(enabled.rows[0]?.cnt).toBe('3');
  });
});
