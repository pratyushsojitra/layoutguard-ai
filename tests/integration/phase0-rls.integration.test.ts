import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';

let ctx: IntegrationContext;

describe('Phase 0: Real-DB integration harness & RLS isolation', () => {
  beforeAll(async () => {
    ctx = await createIntegrationDb();
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('enforces NOBYPASSRLS on ra_dashboard and ra_worker and isolates workspaces', async () => {
    const roles = await ctx.adminPool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('ra_dashboard', 'ra_worker', 'ra_public_audit')`,
    );
    for (const r of roles.rows) {
      expect(r.rolsuper).toBe(false);
      expect(r.rolbypassrls).toBe(false);
    }

    const wsA = await ctx.seedWorkspace({ plan: 'starter' });
    const wsB = await ctx.seedWorkspace({ plan: 'solo' });
    const projA = await ctx.seedProject(wsA.id);
    await ctx.seedPage(wsA.id, projA.id, wsA.ownerId);

    // Without workspace context, ra_dashboard sees 0 rows
    const noCtx = await ctx.apiPool.query('SELECT id FROM app.monitored_pages');
    expect(noCtx.rowCount).toBe(0);

    // Workspace B sees 0 rows of Workspace A
    const cross = await ctx.withWorkspace(
      ctx.apiPool,
      wsB.id,
      (c) => c.query('SELECT id FROM app.monitored_pages'),
      wsB.ownerId,
    );
    expect(cross.rowCount).toBe(0);

    // Workspace A sees its 1 row
    const own = await ctx.withWorkspace(
      ctx.apiPool,
      wsA.id,
      (c) => c.query('SELECT id FROM app.monitored_pages'),
      wsA.ownerId,
    );
    expect(own.rowCount).toBe(1);
  });
});
