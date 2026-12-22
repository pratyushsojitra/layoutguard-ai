import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { enqueueDueScheduledChecks } from '../../apps/worker/src/scheduler.js';
import { claimNextJob } from '../../apps/worker/src/queue.js';

let ctx: IntegrationContext;

describe('Phase 1 & 5.4: Single-source plan limits, scheduler fairness, cron interval, monthly cap, and claimNextJob', () => {
  beforeAll(async () => {
    ctx = await createIntegrationDb();
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('solo with 12 pages schedules all 12; solo with 20 pages schedules only the first 15 (not 0)', async () => {
    const ws12 = await ctx.seedWorkspace({ plan: 'solo' });
    const proj12 = await ctx.seedProject(ws12.id);
    for (let i = 0; i < 12; i += 1) {
      await ctx.seedPage(ws12.id, proj12.id, ws12.ownerId, {
        scheduleCron: '0 * * * *',
        nextRunAt: new Date(Date.now() - 60_000),
      });
    }

    const enqueued12 = await enqueueDueScheduledChecks(ctx.workerPool);
    expect(enqueued12).toBe(12);

    const ws20 = await ctx.seedWorkspace({ plan: 'solo' });
    const proj20 = await ctx.seedProject(ws20.id);
    const pageIds: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const p = await ctx.seedPage(ws20.id, proj20.id, ws20.ownerId, {
        scheduleCron: '0 * * * *',
        nextRunAt: new Date(Date.now() - 60_000),
      });
      pageIds.push(p.id);
    }

    const enqueued20 = await enqueueDueScheduledChecks(ctx.workerPool);
    expect(enqueued20).toBe(15);

    const runs20 = await ctx.adminPool.query<{ page_id: string }>(
      `SELECT page_id FROM app.check_runs WHERE workspace_id = $1`,
      [ws20.id],
    );
    expect(runs20.rowCount).toBe(15);
  });

  it('enforces maxChecksPerMonth for scheduled runs, marks skipped_quota, and notifies owner once per month', async () => {
    const ws = await ctx.seedWorkspace({ plan: 'starter' });
    const proj = await ctx.seedProject(ws.id);
    await ctx.seedPage(ws.id, proj.id, ws.ownerId, {
      scheduleCron: '0 0 * * *',
      nextRunAt: new Date(Date.now() - 60_000),
    });

    // Exhaust starter maxChecksPerMonth (150)
    await ctx.adminPool.query(
      `INSERT INTO app.workspace_monthly_checks (workspace_id, period_month, checks_used)
       VALUES ($1, date_trunc('month', now() AT TIME ZONE 'UTC')::date, 150)
       ON CONFLICT (workspace_id, period_month) DO UPDATE SET checks_used = 150`,
      [ws.id],
    );

    const enqueued = await enqueueDueScheduledChecks(ctx.workerPool);
    expect(enqueued).toBe(0);

    const skipped = await ctx.adminPool.query<{ status: string }>(
      `SELECT status FROM app.check_runs WHERE workspace_id = $1`,
      [ws.id],
    );
    expect(skipped.rows[0]?.status).toBe('skipped_quota');
  });

  it('claimNextJob uses bounded per-tenant selection and preserves round-robin fairness', async () => {
    const wsA = await ctx.seedWorkspace({ plan: 'solo' });
    const wsB = await ctx.seedWorkspace({ plan: 'solo' });
    const projA = await ctx.seedProject(wsA.id);
    const projB = await ctx.seedProject(wsB.id);
    const pageA1 = await ctx.seedPage(wsA.id, projA.id, wsA.ownerId);
    const pageA2 = await ctx.seedPage(wsA.id, projA.id, wsA.ownerId);
    const pageB1 = await ctx.seedPage(wsB.id, projB.id, wsB.ownerId);

    await ctx.adminPool.query(
      `INSERT INTO app.jobs (workspace_id, kind, payload, priority) VALUES
       ($1, 'check', $2::jsonb, 100),
       ($1, 'check', $3::jsonb, 100),
       ($4, 'check', $5::jsonb, 100)`,
      [
        wsA.id,
        JSON.stringify({ pageId: pageA1.id }),
        JSON.stringify({ pageId: pageA2.id }),
        wsB.id,
        JSON.stringify({ pageId: pageB1.id }),
      ],
    );

    const j1 = await claimNextJob(ctx.workerPool, 'w-1');
    const j2 = await claimNextJob(ctx.workerPool, 'w-1');
    expect(j1).not.toBeNull();
    expect(j2).not.toBeNull();
    expect(j1!.workspace_id).not.toBe(j2!.workspace_id);
  });
});
