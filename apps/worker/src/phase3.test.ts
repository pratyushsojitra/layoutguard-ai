import { describe, it, expect, vi } from 'vitest';
import { deflateSync } from 'node:zlib';
import { processCheckJob } from './processor.js';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makeSolidPng(r: number): Buffer {
  const width = 10;
  const height = 10;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = r;
      raw[px + 2] = r;
      raw[px + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('Phase 3: AI quota & global budget enforcement in worker', () => {
  it('sets analysis_skipped_quota when workspace monthly_ai_limit is exhausted and still records deterministic regression', async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const basePng = makeSolidPng(255);
    const curPng = makeSolidPng(255);

    const clientQuery = vi.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes('INSERT INTO app.incidents')) {
        return { rows: [{ id: 'inc-1' }] };
      }
      return { rows: [] };
    });

    const mockPool = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes('FROM app.monitored_pages')) {
          return {
            rows: [
              {
                id: 'page-1',
                workspace_id: 'ws-1',
                project_id: 'proj-1',
                url: 'https://example.com',
                threshold_pct: '0.5',
                mask_selectors: [],
                critical_selectors: ['#cta'],
                created_by: 'u-1',
              },
            ],
          };
        }
        if (sql.includes('FROM app.projects')) {
          return { rows: [{ ignore_hosts: [] }] };
        }
        if (sql.includes('FROM app.baselines')) {
          return {
            rows: [
              {
                viewport: 'desktop',
                artifact_key: 'ws-1/base.png',
                dom_hash: 'h1',
                console_signatures: [],
                network_signatures: [],
              },
            ],
          };
        }
        if (sql.includes('UPDATE app.workspaces') && sql.includes('monthly_ai_limit')) {
          // Simulate quota exhausted (0 rows returned)
          return { rows: [] };
        }
        return { rows: [] };
      }),
      connect: vi.fn(async () => ({ query: clientQuery, release: () => undefined })),
    };

    const visionAnalyze = vi.fn();

    await processCheckJob(
      {
        id: 'job-quota',
        workspace_id: 'ws-1',
        kind: 'check',
        payload: { runId: 'run-q', pageId: 'page-1', isBaseline: false },
        attempts: 1,
        max_attempts: 3,
      },
      {
        pool: mockPool as never,
        runner: {
          capturePage: vi.fn(async () => [
            {
              viewport: 'desktop' as const,
              width: 1440,
              height: 900,
              loadTimeMs: 120,
              pngBuffer: curPng,
              domHash: 'h1',
              newConsoleErrors: [],
              criticalNetworkFailures: [],
              missingCriticalSelectors: ['#cta'],
              layoutIssues: [],
            },
          ]),
        } as never,
        artifacts: {
          getObject: vi.fn(async () => basePng),
          putObject: vi.fn(async () => undefined),
        } as never,
        vision: { modelName: 'gemini-2.5-flash', analyze: visionAnalyze } as never,
        circuitBreaker: { canExecute: () => true, recordSuccess: () => undefined, recordFailure: () => undefined } as never,
      },
    );

    expect(visionAnalyze).not.toHaveBeenCalled();
    const statusUpdate = queries.find(
      (q) => q.sql.includes('UPDATE app.check_runs') && q.params?.includes('analysis_skipped_quota'),
    );
    expect(statusUpdate).toBeDefined();
    const incidentInsert = queries.find((q) => q.sql.includes('INSERT INTO app.incidents'));
    expect(incidentInsert).toBeDefined();
  });
});
