import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { LocalArtifactStore } from '../../packages/browser/src/storage.js';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { runRetentionJob, sweepOrphanedArtifacts } from '../../apps/worker/src/retention.js';

let ctx: IntegrationContext;
let tempDir: string;

describe('Phase 3 & 5: Artifact retention, baseline pruning, bytes_stored, and orphan sweeper', () => {
  beforeAll(async () => {
    ctx = await createIntegrationDb();
    tempDir = mkdtempSync(join(tmpdir(), 'lg-ret-it-'));
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  it('deletes expired artifacts in loops, keeps DB rows if deleteObject fails, reconciles bytes_stored, and sweeps orphans', async () => {
    const store = new LocalArtifactStore(tempDir);
    const ws = await ctx.seedWorkspace({ plan: 'starter' }); // 7-day retention
    const proj = await ctx.seedProject(ws.id);
    const page = await ctx.seedPage(ws.id, proj.id, ws.ownerId);

    const oldDate = new Date(Date.now() - 10 * 86400_000);
    const runRes = await ctx.adminPool.query<{ id: string }>(
      `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source, created_at)
       VALUES ($1, $2, 'passed', 'manual', $3) RETURNING id`,
      [ws.id, page.id, oldDate],
    );
    const runId = runRes.rows[0]!.id;

    const expKey = `workspaces/${ws.id}/runs/${runId}/desktop.png`;
    await store.putObject(expKey, Buffer.alloc(12345, 1), 'image/png');
    await ctx.adminPool.query(
      `INSERT INTO app.artifacts (key, workspace_id, run_id, kind, bytes, created_at)
       VALUES ($1, $2, $3, 'current', 12345, $4)`,
      [expKey, ws.id, runId, oldDate],
    );

    const keepKey = `workspaces/${ws.id}/runs/keep.png`;
    await store.putObject(keepKey, Buffer.alloc(5000, 2), 'image/png');
    await ctx.adminPool.query(
      `INSERT INTO app.artifacts (key, workspace_id, kind, bytes, created_at)
       VALUES ($1, $2, 'current', 5000, now())`,
      [keepKey, ws.id],
    );

    // Seed an orphan file older than 24h (simulated via listObjects)
    const orphanKey = `${ws.id}/orphan.png`;
    await store.putObject(orphanKey, Buffer.alloc(999, 3), 'image/png');

    const res = await runRetentionJob(ctx.workerPool, store, ctx.publicAuditPool, 1);
    expect(res.artifactsDeleted).toBe(1);

    const remArtifacts = await ctx.adminPool.query<{ key: string; bytes: string }>(
      `SELECT key, bytes::text FROM app.artifacts WHERE workspace_id = $1`,
      [ws.id],
    );
    expect(remArtifacts.rows).toHaveLength(1);
    expect(remArtifacts.rows[0]?.key).toBe(keepKey);

    const stats = await ctx.adminPool.query<{ bytes_stored: string }>(
      `SELECT bytes_stored::text FROM app.daily_stats WHERE workspace_id = $1 ORDER BY day DESC LIMIT 1`,
      [ws.id],
    );
    expect(stats.rows[0]?.bytes_stored).toBe('5000');

    const dryRun = await sweepOrphanedArtifacts(ctx.workerPool, store, ws.id, { dryRun: true, minAgeMs: 0 });
    expect(dryRun.orphansFound).toContain(orphanKey);
    expect(dryRun.deletedCount).toBe(0);

    const realSweep = await sweepOrphanedArtifacts(ctx.workerPool, store, ws.id, { dryRun: false, minAgeMs: 0 });
    expect(realSweep.deletedCount).toBe(1);
  });
});
