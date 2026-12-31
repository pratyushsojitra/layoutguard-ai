import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { CircuitBreaker, nextRetryDelaySeconds } from './notifier.js';
import { processCheckJob } from './processor.js';
import { buildPublicAuditSummary } from './publicAudit.js';
import { sanitizeErrorCode } from './queue.js';
import { enqueueDueScheduledChecks } from './scheduler.js';

describe('worker resilience helpers', () => {
  it('trips circuit breaker after threshold failures and respects backoff bounds', () => {
    const cb = new CircuitBreaker(2, 60_000);
    expect(cb.canExecute()).toBe(true);
    cb.recordFailure();
    expect(cb.canExecute()).toBe(true);
    cb.recordFailure();
    expect(cb.canExecute()).toBe(false);
    cb.recordSuccess();
    expect(cb.canExecute()).toBe(true);

    expect(nextRetryDelaySeconds(1, 1)).toBe(30);
    expect(nextRetryDelaySeconds(2, 1)).toBe(60);
    expect(nextRetryDelaySeconds(10, 1)).toBe(3600);
  });

  it('enqueues due scheduled pages inside a transaction', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM app.monitored_pages p')) {
        return {
          rows: [
            {
              id: 'page-1',
              workspace_id: 'ws-1',
              schedule_cron: '0 * * * *',
              timezone: 'UTC',
              plan: 'solo',
              page_rank: '1',
              enabled_count: '1',
            },
          ],
        };
      }
      if (sql.includes('worker_consume_monthly_check')) {
        return { rows: [{ allowed: true, should_notify: false }] };
      }
      if (sql.includes('INSERT INTO app.check_runs')) {
        return { rows: [{ id: 'run-1' }] };
      }
      return { rows: [] };
    });
    const release = vi.fn();
    const pool = { connect: vi.fn(async () => ({ query, release })) } as unknown as Pool;

    const count = await enqueueDueScheduledChecks(pool);
    expect(count).toBe(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('computes bounded public audit health score and diagnostics summary', () => {
    const summary = buildPublicAuditSummary([
      {
        viewport: 'desktop',
        width: 1440,
        height: 900,
        loadTimeMs: 1250,
        pngBuffer: Buffer.from('a'),
        domHash: 'hash-1',
        newConsoleErrors: ['TypeError: x'],
        criticalNetworkFailures: [],
        missingCriticalSelectors: [],
        layoutIssues: [],
      },
      {
        viewport: 'mobile',
        width: 390,
        height: 844,
        loadTimeMs: 3500,
        pngBuffer: Buffer.from('b'),
        domHash: 'hash-2',
        newConsoleErrors: ['TypeError: x'],
        criticalNetworkFailures: ['500 https://example.com/app.css'],
        missingCriticalSelectors: [],
        layoutIssues: [
          {
            code: 'horizontal_overflow',
            severity: 'high',
            message: 'Horizontal overflow of +24px detected.',
          },
        ],
      },
    ]);

    expect(summary.healthScore).toBe(48);
    expect(summary.layoutIssues).toHaveLength(1);
    expect(summary.consoleErrorsCount).toBe(1);
    expect(summary.networkFailuresCount).toBe(1);
    expect(summary.desktopLoadMs).toBe(1250);
    expect(summary.mobileLoadMs).toBe(3500);
  });

  it('recovers automatically when ephemeral baseline file returns ENOENT', async () => {
    const queries: string[] = [];
    const pool = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM app.monitored_pages')) {
          return {
            rows: [
              {
                id: 'page-1',
                workspace_id: 'ws-1',
                url: 'https://example.com/',
                mask_selectors: [],
                critical_selectors: [],
                threshold_pct: '0.50',
                created_by: 'user-1',
              },
            ],
          };
        }
        if (sql.includes('FROM app.baselines')) {
          return {
            rows: [
              {
                viewport: 'desktop',
                artifact_key: 'ws-1/baselines/page-1/gone.png',
                dom_hash: 'old-hash',
              },
            ],
          };
        }
        return { rows: [] };
      }),
    } as unknown as Pool;

    const artifacts = {
      getObject: vi.fn(async () => {
        throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
      }),
      putObject: vi.fn(async () => {}),
      deleteObject: vi.fn(async () => {}),
    };

    const runner = {
      capturePage: vi.fn(async () => [
        {
          viewport: 'desktop' as const,
          width: 1440,
          height: 900,
          loadTimeMs: 320,
          pngBuffer: Buffer.from('png'),
          domHash: 'new-hash',
          newConsoleErrors: [],
          criticalNetworkFailures: [],
          missingCriticalSelectors: [],
          layoutIssues: [],
        },
      ]),
    };

    await processCheckJob(
      {
        id: '1',
        workspace_id: 'ws-1',
        kind: 'check_run',
        payload: { runId: 'run-1', pageId: 'page-1' },
        attempts: 1,
      },
      {
        pool,
        runner: runner as never,
        artifacts,
        vision: { analyze: vi.fn() } as never,
        circuitBreaker: new CircuitBreaker(),
      },
    );

    expect(artifacts.putObject).toHaveBeenCalledTimes(1);
    expect(queries.some((q) => q.includes("status = 'baseline_created'"))).toBe(true);
    expect(sanitizeErrorCode(Object.assign(new Error('missing file'), { code: 'ENOENT' }))).toBe(
      'artifact_missing',
    );
  });
});
