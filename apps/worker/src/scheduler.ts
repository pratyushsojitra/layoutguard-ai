import type { Pool } from 'pg';

/**
 * Claims due scheduled pages using FOR UPDATE SKIP LOCKED, enqueues check_runs + jobs,
 * and advances next_run_at by 24 hours so scheduled monitoring runs automatically.
 */
export async function enqueueDueScheduledChecks(pool: Pool): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const due = await client.query<{ id: string; workspace_id: string }>(
      `SELECT id, workspace_id
       FROM app.monitored_pages
       WHERE enabled = true
         AND schedule_cron IS NOT NULL
         AND next_run_at IS NOT NULL
         AND next_run_at <= now()
       ORDER BY next_run_at ASC
       LIMIT 25
       FOR UPDATE SKIP LOCKED`,
    );

    for (const page of due.rows) {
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
         SET next_run_at = now() + interval '24 hours'
         WHERE id = $1`,
        [page.id],
      );
    }

    await client.query('COMMIT');
    return due.rows.length;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
