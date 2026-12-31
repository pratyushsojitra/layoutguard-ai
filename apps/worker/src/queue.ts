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
    `WITH bounded_queue AS (
       SELECT id, workspace_id, priority, available_at
       FROM app.jobs
       WHERE status = 'queued' AND available_at <= now()
       ORDER BY priority ASC, available_at ASC, id ASC
       LIMIT 200
     ),
     running_counts AS (
       SELECT workspace_id, count(*)::int AS running_cnt
       FROM app.jobs
       WHERE status = 'running' AND workspace_id IS NOT NULL
       GROUP BY workspace_id
     ),
     per_tenant AS (
       SELECT DISTINCT ON (bq.workspace_id, bq.priority)
              bq.id,
              bq.priority,
              bq.available_at,
              COALESCE(rc.running_cnt, 0) AS running_cnt
       FROM bounded_queue bq
       LEFT JOIN running_counts rc ON rc.workspace_id = bq.workspace_id
       ORDER BY bq.workspace_id, bq.priority, bq.available_at ASC, bq.id ASC
     ),
     candidate AS (
       SELECT j.id
       FROM per_tenant pt
       JOIN app.jobs j ON j.id = pt.id
       ORDER BY pt.priority ASC, pt.running_cnt ASC, pt.available_at ASC, pt.id ASC
       FOR UPDATE OF j SKIP LOCKED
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

export async function releaseJobLease(pool: Pool, jobId: string, workerId: string): Promise<void> {
  await pool.query(
    `UPDATE app.jobs
     SET status = 'queued',
         locked_by = NULL,
         lease_expires_at = NULL,
         attempts = GREATEST(0, attempts - 1)
     WHERE id = $1::bigint AND status = 'running' AND locked_by = $2`,
    [jobId, workerId],
  );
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

const BACKOFF_SCHEDULE_MS = [30_000, 120_000, 600_000] as const;

const NON_RETRYABLE_CODES = new Set([
  'target_blocked',
  'invalid_url',
  'missing_baseline_approver',
  'page_not_found',
  'unknown_job_kind',
]);

const KNOWN_ERROR_CODES = new Set([
  ...NON_RETRYABLE_CODES,
  'browser_timeout',
  'browser_crashed',
  'network_timeout',
  'network_unreachable',
  'r2_put_failed',
  'r2_get_failed',
  'internal_error',
]);

export function computeBackoffMs(attempt: number, rng: () => number = Math.random): number {
  const idx = Math.min(Math.max(attempt - 1, 0), BACKOFF_SCHEDULE_MS.length - 1);
  const base = BACKOFF_SCHEDULE_MS[idx]!;
  const jitterFactor = 0.8 + rng() * 0.4;
  return Math.round(base * jitterFactor);
}

export function isRetryableError(code: string): boolean {
  return !NON_RETRYABLE_CODES.has(code);
}

export function sanitizeErrorCode(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const trimmed = msg.trim();
  if (KNOWN_ERROR_CODES.has(trimmed)) {
    return trimmed;
  }
  const lower = trimmed.toLowerCase();
  if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT' || lower.includes('enoent')) {
    return 'artifact_missing';
  }
  if (lower.includes('etimedout') || lower.includes('timeout')) {
    return lower.includes('browser') || lower.includes('capture') ? 'browser_timeout' : 'network_timeout';
  }
  if (lower.includes('econnrefused') || lower.includes('enotfound') || lower.includes('econnreset')) {
    return 'network_unreachable';
  }
  if (lower.includes('disconnected') || lower.includes('target closed') || lower.includes('browser_crash')) {
    return 'browser_crashed';
  }
  if (lower.includes('target_blocked')) return 'target_blocked';
  if (lower.includes('missing_baseline_approver')) return 'missing_baseline_approver';
  if (lower.includes('unknown_job_kind')) return 'unknown_job_kind';
  return 'internal_error';
}

export type JobHandlerMap = Record<string, (job: ClaimedJob) => Promise<void>>;

export async function dispatchJob(job: ClaimedJob, handlers: JobHandlerMap): Promise<void> {
  const handler = handlers[job.kind];
  if (!handler) {
    throw new Error(`unknown_job_kind:${job.kind}`);
  }
  await handler(job);
}

export async function failJob(
  pool: Pool,
  jobId: string,
  errorCode: string,
  retryable: boolean,
): Promise<void> {
  const safeCode = sanitizeErrorCode(new Error(errorCode));
  const jobRes = await pool.query<{ attempts: number; max_attempts: number; payload: Record<string, unknown> }>(
    'SELECT attempts, max_attempts, payload FROM app.jobs WHERE id = $1::bigint',
    [jobId],
  );
  const row = jobRes.rows[0];
  const attempts = row?.attempts ?? 1;
  const maxAttempts = row?.max_attempts ?? 3;
  const isDeadLetter = !retryable || attempts >= maxAttempts;
  const delayMs = computeBackoffMs(attempts);

  await pool.query(
    `UPDATE app.jobs
     SET status = CASE WHEN $3::boolean THEN 'dead_letter'::app.job_status
                       ELSE 'queued'::app.job_status END,
         locked_by = NULL,
         lease_expires_at = NULL,
         available_at = now() + ($4::text || ' milliseconds')::interval,
         last_error_code = left($2, 60)
     WHERE id = $1::bigint`,
    [jobId, safeCode, isDeadLetter, String(delayMs)],
  );

  const runId = typeof row?.payload?.['runId'] === 'string' ? row.payload['runId'] : null;
  if (runId) {
    await pool.query(
      `UPDATE app.check_runs
       SET status = 'failed',
           failure_code = left($2, 60),
           finished_at = CASE WHEN $3::boolean THEN now() ELSE finished_at END
       WHERE id = $1`,
      [runId, safeCode, isDeadLetter],
    );
  }
}

export async function pruneOldJobsAndNotifications(pool: Pool): Promise<{ jobsDeleted: number; notificationsDeleted: number }> {
  const res = await pool.query<{ jobs_deleted: number; notifications_deleted: number }>(
    `SELECT jobs_deleted, notifications_deleted FROM app.worker_prune_old_jobs_and_notifications()`,
  );
  return {
    jobsDeleted: res.rows[0]?.jobs_deleted ?? 0,
    notificationsDeleted: res.rows[0]?.notifications_deleted ?? 0,
  };
}
