import type { Pool } from 'pg';
import { CronExpressionParser } from 'cron-parser';
import { getPlanLimits } from '@layoutguard/contracts';

export function computeNextRunAt(
  scheduleCron: string,
  timezone = 'UTC',
  fromDate: Date = new Date(),
  jitterMs: number = Math.floor(Math.random() * 60_000),
  minIntervalMinutes = 0,
): Date {
  const expr = CronExpressionParser.parse(scheduleCron, {
    currentDate: fromDate,
    tz: timezone || 'UTC',
  });
  const next = expr.next().toDate();
  const minAllowedMs = fromDate.getTime() + minIntervalMinutes * 60_000;
  const baseMs = Math.max(next.getTime(), minAllowedMs);
  return new Date(baseMs + jitterMs);
}

/**
 * Claims due scheduled pages using FOR UPDATE SKIP LOCKED, enforces per-page rank
 * against the shared plan catalog (skipping only pages beyond the limit, never the whole workspace),
 * clamps next_run_at to minCheckIntervalMinutes, and enforces maxChecksPerMonth.
 */
export async function enqueueDueScheduledChecks(pool: Pool): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const due = await client.query<{
      id: string;
      workspace_id: string;
      schedule_cron: string;
      timezone: string;
      plan: string;
      page_rank: string;
      enabled_count: string;
    }>(
      `WITH ranked_pages AS (
         SELECT id,
                row_number() OVER (PARTITION BY workspace_id ORDER BY created_at ASC, id ASC) AS page_rank,
                count(*) OVER (PARTITION BY workspace_id) AS enabled_count
         FROM app.monitored_pages
         WHERE enabled = true
       )
       SELECT p.id, p.workspace_id, p.schedule_cron, p.timezone, w.plan,
              rp.page_rank::text, rp.enabled_count::text
       FROM app.monitored_pages p
       JOIN ranked_pages rp ON rp.id = p.id
       JOIN app.workspaces w ON w.id = p.workspace_id
       WHERE p.enabled = true
         AND w.deleted_at IS NULL
         AND p.schedule_cron IS NOT NULL
         AND p.next_run_at IS NOT NULL
         AND p.next_run_at <= now()
         AND NOT EXISTS (
           SELECT 1 FROM app.check_runs r
           WHERE r.page_id = p.id AND r.status IN ('queued', 'running')
         )
       ORDER BY p.next_run_at ASC
       LIMIT 100
       FOR UPDATE OF p SKIP LOCKED`,
    );

    let enqueued = 0;
    const updatedPausedWorkspaces = new Set<string>();

    for (const page of due.rows) {
      const limits = getPlanLimits(page.plan);
      const nextRunAt = computeNextRunAt(
        page.schedule_cron,
        page.timezone,
        new Date(),
        Math.floor(Math.random() * 60_000),
        limits.minCheckIntervalMinutes,
      );
      const enabledCount = Number(page.enabled_count);
      const pageRank = Number(page.page_rank);

      if (!updatedPausedWorkspaces.has(page.workspace_id)) {
        updatedPausedWorkspaces.add(page.workspace_id);
        const pausedCount = Math.max(0, enabledCount - limits.maxPages);
        await client.query(
          'SELECT app.worker_set_paused_pages_count($1, $2)',
          [page.workspace_id, pausedCount],
        );
      }

      if (pageRank > limits.maxPages) {
        await client.query(
          'UPDATE app.monitored_pages SET next_run_at = $2 WHERE id = $1',
          [page.id, nextRunAt],
        );
        continue;
      }

      const quotaRes = await client.query<{ allowed: boolean; should_notify: boolean }>(
        `SELECT allowed, should_notify FROM app.worker_consume_monthly_check($1, $2)`,
        [page.workspace_id, limits.maxChecksPerMonth],
      );

      if (!quotaRes.rows[0]?.allowed) {
        await client.query(
          `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
           VALUES ($1, $2, 'skipped_quota', 'schedule')`,
          [page.workspace_id, page.id],
        );
        await client.query(
          'UPDATE app.monitored_pages SET next_run_at = $2 WHERE id = $1',
          [page.id, nextRunAt],
        );
        continue;
      }

      const runRes = await client.query<{ id: string }>(
        `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
         VALUES ($1, $2, 'queued', 'schedule')
         RETURNING id`,
        [page.workspace_id, page.id],
      );
      const runId = runRes.rows[0]!.id;

      await client.query(
        `INSERT INTO app.jobs (workspace_id, kind, payload, priority)
         VALUES ($1, 'check', $2::jsonb, 100)`,
        [page.workspace_id, JSON.stringify({ runId, pageId: page.id, isBaseline: false })],
      );

      await client.query(
        `UPDATE app.monitored_pages
         SET next_run_at = $2
         WHERE id = $1`,
        [page.id, nextRunAt],
      );
      enqueued += 1;
    }

    await client.query('COMMIT');
    return enqueued;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
