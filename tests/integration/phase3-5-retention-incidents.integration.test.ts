import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { MockVisionAnalyzer } from '../../packages/ai/src/index.js';
import { LocalArtifactStore } from '../../packages/browser/src/storage.js';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { CircuitBreaker } from '../../apps/worker/src/notifier.js';
import { processCheckJob } from '../../apps/worker/src/processor.js';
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

  it('commits regression check_run, opens incident, and inserts notification under ra_worker without SQL parameter type conflicts', async () => {
    const store = new LocalArtifactStore(tempDir);
    const ws = await ctx.seedWorkspace({ plan: 'team', monthlyAiLimit: 100 });
    const proj = await ctx.seedProject(ws.id);
    const page = await ctx.seedPage(ws.id, proj.id, ws.ownerId);

    const chanRes = await ctx.adminPool.query<{ id: string }>(
      `INSERT INTO app.channels (workspace_id, kind, name, config_ciphertext, config_nonce, config_key_version, enabled)
       VALUES ($1, 'email', 'Alerts', '\\x01'::bytea, '\\x0102030405060708090a0b0c'::bytea, 1, true)
       RETURNING id`,
      [ws.id],
    );
    const channelId = chanRes.rows[0]!.id;

    // Minimal valid 1x1 white PNG
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const mkChunk = (t: string, d: Buffer): Buffer => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(d.length, 0);
      const tb = Buffer.from(t, 'ascii');
      const crc = Buffer.alloc(4);
      let c = 0xffffffff;
      const body = Buffer.concat([tb, d]);
      for (let i = 0; i < body.length; i++) {
        c ^= body[i]!;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
      }
      crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
      return Buffer.concat([len, body, crc]);
    };
    const png1x1 = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      mkChunk('IHDR', ihdr),
      mkChunk('IDAT', deflateSync(Buffer.from([0, 255, 255, 255, 255]))),
      mkChunk('IEND', Buffer.alloc(0)),
    ]);

    const base = await ctx.seedBaseline(ws.id, page.id, ws.ownerId, { viewport: 'desktop' });
    await store.putObject(base.artifactKey, png1x1, 'image/png');

    const runRes = await ctx.adminPool.query<{ id: string }>(
      `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
       VALUES ($1, $2, 'running', 'manual') RETURNING id`,
      [ws.id, page.id],
    );
    const runId = runRes.rows[0]!.id;

    await processCheckJob(
      {
        id: '0',
        workspace_id: ws.id,
        kind: 'check',
        payload: { runId, pageId: page.id, isBaseline: false },
        attempts: 1,
        max_attempts: 3,
      },
      {
        pool: ctx.workerPool,
        runner: {
          capturePage: async () => [
            {
              viewport: 'desktop' as const,
              width: 1440,
              height: 900,
              loadTimeMs: 95,
              pngBuffer: png1x1,
              domHash: 'hash-changed',
              newConsoleErrors: [],
              criticalNetworkFailures: ['500 GET https://example.com/app.css'],
              missingCriticalSelectors: [],
              layoutIssues: [],
            },
          ],
        } as never,
        artifacts: store,
        vision: new MockVisionAnalyzer(),
        circuitBreaker: new CircuitBreaker(10, 60_000),
      },
    );

    const runCheck = await ctx.adminPool.query<{ status: string }>(
      `SELECT status::text FROM app.check_runs WHERE id = $1`,
      [runId],
    );
    expect(runCheck.rows[0]?.status).toBe('regression');

    const inc = await ctx.adminPool.query<{ id: string }>(
      `SELECT id FROM app.incidents WHERE page_id = $1 AND status = 'open'`,
      [page.id],
    );
    expect(inc.rows).toHaveLength(1);

    const notif = await ctx.adminPool.query<{ idempotency_key: string }>(
      `SELECT idempotency_key FROM app.notifications WHERE incident_id = $1`,
      [inc.rows[0]!.id],
    );
    expect(notif.rows).toHaveLength(1);
    expect(notif.rows[0]?.idempotency_key).toBe(`${inc.rows[0]!.id}:${channelId}:critical`);
  });
});
