import { describe, it, expect, vi } from 'vitest';
import { processCheckJob } from './processor.js';
import { computeBackoffMs, isRetryableError, sanitizeErrorCode, dispatchJob } from './queue.js';
import { computeNextRunAt, enqueueDueScheduledChecks } from './scheduler.js';

describe('Phase 1: processor baseline & idempotency', () => {
  it('saves initial baseline using page.created_by and marks status baseline_created', async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const mockPool = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes('FROM app.monitored_pages')) {
          return {
            rows: [
              {
                id: 'page-1',
                workspace_id: 'ws-1',
                url: 'https://example.com',
                threshold_pct: '0.5',
                mask_selectors: [],
                critical_selectors: [],
                created_by: 'user-creator-1',
              },
            ],
          };
        }
        if (sql.includes('FROM app.baselines') && sql.includes('DISTINCT ON')) {
          return { rows: [] };
        }
        return { rows: [] };
      }),
    };

    const mockArtifacts = {
      putObject: vi.fn(async () => undefined),
      getObject: vi.fn(async () => Buffer.from('')),
      deleteObject: vi.fn(async () => undefined),
    };

    const mockRunner = {
      capturePage: vi.fn(async () => [
        {
          viewport: 'desktop' as const,
          width: 1440,
          height: 900,
          loadTimeMs: 250,
          pngBuffer: Buffer.from('fake-png'),
          domHash: 'hash-1',
          newConsoleErrors: [],
          criticalNetworkFailures: [],
          missingCriticalSelectors: [],
          layoutIssues: [],
        },
      ]),
    };

    await processCheckJob(
      {
        id: 'job-1',
        workspace_id: 'ws-1',
        kind: 'check',
        payload: { runId: 'run-1', pageId: 'page-1', isBaseline: true },
        attempts: 1,
        max_attempts: 3,
      },
      {
        pool: mockPool as never,
        runner: mockRunner as never,
        artifacts: mockArtifacts as never,
        vision: { analyze: vi.fn() } as never,
        circuitBreaker: { canCall: () => true, recordSuccess: () => undefined, recordFailure: () => undefined } as never,
      },
    );

    const baselineInsert = queries.find((q) => q.sql.includes('INSERT INTO app.baselines'));
    expect(baselineInsert).toBeDefined();
    expect(baselineInsert?.params).toContain('user-creator-1');

    const statusUpdate = queries.find((q) => q.sql.includes('UPDATE app.check_runs') && q.sql.includes('baseline_created'));
    expect(statusUpdate).toBeDefined();
  });

  it('throws missing_baseline_approver if no approvedBy and no created_by exist', async () => {
    const mockPool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM app.monitored_pages')) {
          return {
            rows: [
              {
                id: 'page-1',
                workspace_id: 'ws-1',
                url: 'https://example.com',
                threshold_pct: '0.5',
                mask_selectors: [],
                critical_selectors: [],
                created_by: null,
              },
            ],
          };
        }
        if (sql.includes('FROM app.baselines')) {
          return { rows: [] };
        }
        return { rows: [] };
      }),
    };

    await expect(
      processCheckJob(
        {
          id: 'job-2',
          workspace_id: 'ws-1',
          kind: 'check',
          payload: { runId: 'run-2', pageId: 'page-1', isBaseline: true },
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
                loadTimeMs: 100,
                pngBuffer: Buffer.from('x'),
                domHash: 'h',
                newConsoleErrors: [],
                criticalNetworkFailures: [],
                missingCriticalSelectors: [],
                layoutIssues: [],
              },
            ]),
          } as never,
          artifacts: { putObject: vi.fn(async () => undefined) } as never,
          vision: { analyze: vi.fn() } as never,
          circuitBreaker: { canCall: () => true } as never,
        },
      ),
    ).rejects.toThrow('missing_baseline_approver');
  });
});

describe('Phase 1: queue backoff, error sanitization, and handler registry', () => {
  it('computes exponential backoff with jitter around 30s, 2m, 10m', () => {
    const b1 = computeBackoffMs(1, () => 0.5);
    const b2 = computeBackoffMs(2, () => 0.5);
    const b3 = computeBackoffMs(3, () => 0.5);
    expect(b1).toBe(30_000);
    expect(b2).toBe(120_000);
    expect(b3).toBe(600_000);

    const b1Low = computeBackoffMs(1, () => 0);
    const b1High = computeBackoffMs(1, () => 1);
    expect(b1Low).toBeGreaterThanOrEqual(24_000);
    expect(b1High).toBeLessThanOrEqual(36_000);
  });

  it('identifies non-retryable errors and sanitizes raw error messages', () => {
    expect(isRetryableError('target_blocked')).toBe(false);
    expect(isRetryableError('invalid_url')).toBe(false);
    expect(isRetryableError('missing_baseline_approver')).toBe(false);
    expect(isRetryableError('browser_timeout')).toBe(true);

    expect(sanitizeErrorCode(new Error('ETIMEDOUT connecting to 10.0.0.1: password=secret'))).toBe('network_timeout');
    expect(sanitizeErrorCode(new Error('target_blocked'))).toBe('target_blocked');
    expect(sanitizeErrorCode(new Error('Random SQL error: relation foo does not exist'))).toBe('internal_error');
  });

  it('fails loudly on unknown job kinds instead of marking succeeded', async () => {
    await expect(
      dispatchJob(
        {
          id: 'job-unknown',
          workspace_id: 'ws-1',
          kind: 'unknown_kind' as never,
          payload: {},
          attempts: 1,
          max_attempts: 3,
        },
        {},
      ),
    ).rejects.toThrow('unknown_job_kind');
  });
});

describe('Phase 1: scheduler cron + timezone + active run skip', () => {
  it('computes next_run_at from schedule_cron in page timezone with jitter', () => {
    const base = new Date('2026-01-01T00:00:00.000Z');
    const next = computeNextRunAt('0 9 * * *', 'Asia/Kolkata', base, 0);
    // 09:00 IST = 03:30 UTC
    expect(next.toISOString()).toBe('2026-01-01T03:30:00.000Z');
  });

  it('skips pages that already have a queued or running run', async () => {
    const queries: string[] = [];
    const queryFn = vi.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('FROM app.monitored_pages')) {
        return { rows: [] };
      }
      return { rows: [] };
    });
    const mockPool = {
      connect: vi.fn(async () => ({ query: queryFn, release: () => undefined })),
    };
    await enqueueDueScheduledChecks(mockPool as never);
    const selectSql = queries.find((q) => q.includes('FROM app.monitored_pages'));
    expect(selectSql).toContain("NOT EXISTS");
    expect(selectSql).toContain("'queued'");
    expect(selectSql).toContain("'running'");
  });
});
