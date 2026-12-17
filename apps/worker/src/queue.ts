import type { Pool } from 'pg';

export interface ClaimedJob {
  id: string;
  workspace_id: string | null;
  kind: 'check' | 'notification' | 'retention';
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export async function claimNextJob(pool: Pool, workerId: string): Promise<ClaimedJob | null> {
  const res = await pool.query<ClaimedJob>(
    `WITH candidate AS (
       SELECT id FROM app.jobs
       WHERE status = 'queued' AND available_at <= now()
       ORDER BY priority ASC, available_at ASC, id ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE app.jobs j
     SET status = 'running',
         locked_by = $1,
         lease_expires_at = now() + interval '60 seconds',
         attempts = attempts + 1
     FROM candidate c
     WHERE j.id = c.id
     RETURNING j.id::text, j.workspace_id, j.kind, j.payload, j.attempts, j.max_attempts`,
    [workerId],
  );
  return res.rows[0] ?? null;
}

export async function renewJobLease(pool: Pool, jobId: string, workerId: string): Promise<void> {
  await pool.query(
    `UPDATE app.jobs
     SET lease_expires_at = now() + interval '60 seconds'
     WHERE id = $1::bigint AND status = 'running' AND locked_by = $2`,
    [jobId, workerId],
  );
}

export async function sweepExpiredLeases(pool: Pool): Promise<number> {
  const res = await pool.query(
    `UPDATE app.jobs
     SET status = CASE WHEN attempts >= max_attempts THEN 'dead_letter'::app.job_status
                       ELSE 'queued'::app.job_status END,
         locked_by = NULL,
         lease_expires_at = NULL,
         available_at = now() + interval '30 seconds',
         last_error_code = 'lease_expired'
     WHERE status = 'running' AND lease_expires_at < now()`,
  );
  return res.rowCount ?? 0;
}

export async function completeJob(pool: Pool, jobId: string): Promise<void> {
  await pool.query(
    `UPDATE app.jobs
     SET status = 'succeeded', locked_by = NULL, lease_expires_at = NULL, finished_at = now()
     WHERE id = $1::bigint`,
    [jobId],
  );
}

export async function failJob(
  pool: Pool,
  jobId: string,
  errorCode: string,
  retryable: boolean,
): Promise<void> {
  await pool.query(
    `UPDATE app.jobs
     SET status = CASE WHEN $3::boolean = false OR attempts >= max_attempts THEN 'dead_letter'::app.job_status
                       ELSE 'queued'::app.job_status END,
         locked_by = NULL,
         lease_expires_at = NULL,
         available_at = now() + interval '30 seconds',
         last_error_code = left($2, 60)
     WHERE id = $1::bigint`,
    [jobId, errorCode, retryable],
  );
}
