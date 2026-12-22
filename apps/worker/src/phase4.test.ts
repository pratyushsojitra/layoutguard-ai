import { describe, it, expect, vi } from 'vitest';
import { runRetentionJob } from './retention.js';
import { sweepExpiredPublicAudits, processNextPublicAudit } from './publicAudit.js';
import { claimNextJob } from './queue.js';

describe('Phase 4: retention, public audit isolation, and tenant fairness', () => {
  it('retention job deletes expired artifacts/rows by plan (7d starter, 90d paid) and prunes expired public audits', async () => {
    const deletedKeys: string[] = [];
    const queries: string[] = [];
    let artifactsQueried = false;
    const mockPool = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM app.artifacts a') && !artifactsQueried) {
          artifactsQueried = true;
          return {
            rows: [
              { key: 'ws-1/runs/run-old/desktop.png' },
              { key: 'ws-1/runs/run-old/desktop-diff.png' },
            ],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    const mockPublicPool = {
      query: vi.fn(async () => ({ rowCount: 2 })),
    };
    const mockArtifacts = {
      deleteObject: vi.fn(async (k: string) => {
        deletedKeys.push(k);
      }),
    };

    const res = await runRetentionJob(mockPool as never, mockArtifacts as never, mockPublicPool as never);
    expect(deletedKeys).toEqual([
      'ws-1/runs/run-old/desktop.png',
      'ws-1/runs/run-old/desktop-diff.png',
    ]);
    expect(res.artifactsDeleted).toBe(2);
    expect(res.publicAuditsDeleted).toBe(2);
  });

  it('recovers stuck running public audits via sweepExpiredPublicAudits and stores previews as artifacts', async () => {
    const sweepPool = {
      query: vi.fn(async () => ({ rowCount: 3 })),
    };
    const recovered = await sweepExpiredPublicAudits(sweepPool as never);
    expect(recovered).toBe(3);

    const putCalls: string[] = [];
    const clientQuery = vi.fn(async (sql: string) => {
      if (sql.includes('FROM public_audit.audits')) {
        return { rows: [{ id: 'audit-1', target_url: 'https://example.com' }] };
      }
      return { rows: [] };
    });
    const publicPool = {
      connect: vi.fn(async () => ({ query: clientQuery, release: () => undefined })),
      query: vi.fn(async () => ({ rows: [] })),
    };
    const runner = {
      capturePage: vi.fn(async () => [
        {
          viewport: 'desktop' as const,
          width: 1440,
          height: 900,
          loadTimeMs: 200,
          pngBuffer: Buffer.from('png'),
          previewJpegBase64: Buffer.from('jpeg-preview').toString('base64'),
          domHash: 'h',
          newConsoleErrors: [],
          criticalNetworkFailures: [],
          missingCriticalSelectors: [],
          layoutIssues: [],
        },
      ]),
    };
    const artifacts = {
      putObject: vi.fn(async (key: string) => {
        putCalls.push(key);
      }),
    };

    const ran = await processNextPublicAudit(publicPool as never, runner as never, artifacts as never, 0);
    expect(ran).toBe(true);
    expect(putCalls).toEqual(['public-audits/audit-1/desktop.jpg']);
  });

  it('claimNextJob uses tenant round-robin fairness within the same priority', async () => {
    let capturedSql = '';
    const mockPool = {
      query: vi.fn(async (sql: string) => {
        capturedSql = sql;
        return { rows: [] };
      }),
    };
    await claimNextJob(mockPool as never, 'worker-1');
    expect(capturedSql).toContain('bounded_queue');
    expect(capturedSql).toContain('DISTINCT ON (bq.workspace_id, bq.priority)');
  });
});
