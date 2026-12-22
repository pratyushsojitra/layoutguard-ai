import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { CircuitBreaker, nextRetryDelaySeconds } from './notifier.js';
import { buildPublicAuditSummary } from './publicAudit.js';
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
});
