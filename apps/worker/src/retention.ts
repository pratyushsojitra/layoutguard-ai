import type { Pool } from 'pg';
import type { ArtifactStore } from '@layoutguard/browser';
import { getPlanLimits } from '@layoutguard/contracts';
import { pruneOldJobsAndNotifications } from './queue.js';

export interface RetentionResult {
  artifactsDeleted: number;
  diffsDeleted: number;
  runsDeleted: number;
  baselinesPruned: number;
  publicAuditsDeleted: number;
  jobsDeleted: number;
  notificationsDeleted: number;
  reEnqueued: boolean;
}

/**
 * Deletes expired artifacts (using plan retentionDays from shared catalog) in time-boxed batches,
 * deletes artifact DB rows ONLY when object deletion succeeds, prunes excess baselines (> 5)
 * with their artifacts, reconciles daily_stats.bytes_stored from SUM(bytes), and prunes old jobs/notifications.
 */
export async function runRetentionJob(
  pool: Pool,
  artifacts: ArtifactStore,
  publicAuditPool?: Pool | null,
  batchSize = 100,
  maxDurationMs = 5 * 60_000,
): Promise<RetentionResult> {
  const startedAt = Date.now();
  let artifactsDeleted = 0;
  let diffsDeleted = 0;
  let baselinesPruned = 0;
  let reEnqueued = false;

  const plans = ['starter', 'solo', 'agency', 'team'] as const;
  const retentionCase = plans
    .map((p) => `WHEN '${p}' THEN interval '${getPlanLimits(p).retentionDays} days'`)
    .join(' ');

  // 1. Delete expired artifacts in batches until empty or time-boxed
  while (Date.now() - startedAt < maxDurationMs) {
    const expiredArtifacts = await pool.query<{ key: string }>(
      `SELECT a.key
       FROM app.artifacts a
       JOIN app.workspaces w ON w.id = a.workspace_id
       WHERE a.created_at < now() - (CASE w.plan ${retentionCase} ELSE interval '7 days' END)
       ORDER BY a.created_at ASC
       LIMIT $1`,
      [batchSize],
    );
    if (expiredArtifacts.rows.length === 0) break;

    const deletedKeys: string[] = [];
    for (const row of expiredArtifacts.rows) {
      try {
        await artifacts.deleteObject(row.key);
        deletedKeys.push(row.key);
      } catch {
        // Leave DB row intact so next retention run retries
      }
    }
    if (deletedKeys.length > 0) {
      await pool.query('DELETE FROM app.artifacts WHERE key = ANY($1::text[])', [deletedKeys]);
      artifactsDeleted += deletedKeys.length;
    }
    if (deletedKeys.length < expiredArtifacts.rows.length) {
      break;
    }
  }

  if (Date.now() - startedAt >= maxDurationMs) {
    await pool.query(
      `INSERT INTO app.jobs (workspace_id, kind, payload, priority) VALUES (NULL, 'retention', '{}'::jsonb, 200)`,
    );
    reEnqueued = true;
  }

  // 2. Delete expired visual_diffs & check_runs
  while (Date.now() - startedAt < maxDurationMs) {
    const diffDel = await pool.query(
      `DELETE FROM app.visual_diffs vd
       USING app.workspaces w
       WHERE vd.workspace_id = w.id
         AND vd.id IN (
           SELECT vd2.id FROM app.visual_diffs vd2
           JOIN app.workspaces w2 ON w2.id = vd2.workspace_id
           WHERE vd2.created_at < now() - (CASE w2.plan ${retentionCase} ELSE interval '7 days' END)
           LIMIT $1
         )`,
      [batchSize],
    );
    const cnt = diffDel.rowCount ?? 0;
    diffsDeleted += cnt;
    if (cnt < batchSize) break;
  }

  const runsRes = await pool.query(
    `DELETE FROM app.check_runs r
     USING app.workspaces w
     WHERE r.workspace_id = w.id
       AND r.created_at < now() - (CASE w.plan ${retentionCase} ELSE interval '7 days' END)
       AND NOT EXISTS (SELECT 1 FROM app.incidents i WHERE i.first_run_id = r.id OR i.latest_run_id = r.id)`,
  );

  // 3. Prune baselines beyond latest 5 per (page_id, viewport) when unreferenced
  const oldBaselines = await pool.query<{ id: string; artifact_key: string }>(
    `WITH ranked AS (
       SELECT b.id, b.artifact_key,
              row_number() OVER (PARTITION BY b.page_id, b.viewport ORDER BY b.created_at DESC) AS rn
       FROM app.baselines b
     )
     SELECT r.id, r.artifact_key
     FROM ranked r
     WHERE r.rn > 5
       AND NOT EXISTS (SELECT 1 FROM app.visual_diffs vd WHERE vd.baseline_artifact_key = r.artifact_key)
       AND NOT EXISTS (
         SELECT 1 FROM app.incidents i
         JOIN app.check_runs cr ON cr.id = i.latest_run_id
         WHERE i.status = 'open' AND cr.page_id = (SELECT page_id FROM app.baselines WHERE id = r.id)
       )
     LIMIT $1`,
    [batchSize],
  );
  for (const b of oldBaselines.rows) {
    try {
      await artifacts.deleteObject(b.artifact_key);
      await pool.query('DELETE FROM app.artifacts WHERE key = $1', [b.artifact_key]);
      await pool.query('DELETE FROM app.baselines WHERE id = $1', [b.id]);
      baselinesPruned += 1;
    } catch {
      // Retry later
    }
  }

  // 4. Reconcile daily_stats.bytes_stored from SUM(bytes) in app.artifacts
  await pool.query('SELECT app.worker_reconcile_bytes_stored()');

  let publicAuditsDeleted = 0;
  if (publicAuditPool) {
    const pubRes = await publicAuditPool.query('DELETE FROM public_audit.audits WHERE expires_at < now()').catch(() => ({ rowCount: 0 }));
    publicAuditsDeleted = pubRes.rowCount ?? 0;
  } else {
    const pubRes = await pool.query('DELETE FROM public_audit.audits WHERE expires_at < now()').catch(() => ({ rowCount: 0 }));
    publicAuditsDeleted = pubRes.rowCount ?? 0;
  }

  const pruned = await pruneOldJobsAndNotifications(pool);
  await pool.query('DELETE FROM app.rate_limit_buckets WHERE expires_at < now()').catch(() => {});

  return {
    artifactsDeleted,
    diffsDeleted,
    runsDeleted: runsRes.rowCount ?? 0,
    baselinesPruned,
    publicAuditsDeleted,
    jobsDeleted: pruned.jobsDeleted,
    notificationsDeleted: pruned.notificationsDeleted,
    reEnqueued,
  };
}

export async function sweepOrphanedArtifacts(
  pool: Pool,
  artifacts: ArtifactStore,
  workspaceId: string,
  opts: { dryRun?: boolean; minAgeMs?: number } = {},
): Promise<{ orphansFound: string[]; deletedCount: number }> {
  if (!artifacts.listObjects) {
    return { orphansFound: [], deletedCount: 0 };
  }
  const minAgeMs = opts.minAgeMs ?? 24 * 3600_000;
  const now = Date.now();
  const objects = await artifacts.listObjects(`${workspaceId}/`);
  const dbRes = await pool.query<{ key: string }>(
    'SELECT key FROM app.artifacts WHERE workspace_id = $1',
    [workspaceId],
  );
  const knownKeys = new Set(dbRes.rows.map((r) => r.key));

  const orphansFound: string[] = [];
  let deletedCount = 0;
  for (const obj of objects) {
    if (!knownKeys.has(obj.key) && now - obj.lastModifiedMs >= minAgeMs) {
      orphansFound.push(obj.key);
      if (!opts.dryRun) {
        await artifacts.deleteObject(obj.key);
        deletedCount += 1;
      }
    }
  }
  return { orphansFound, deletedCount };
}

export async function enqueueDailyRetentionJob(pool: Pool): Promise<boolean> {
  const existing = await pool.query(
    `SELECT 1 FROM app.jobs
     WHERE kind = 'retention'
       AND (status IN ('queued', 'running') OR finished_at > now() - interval '24 hours')
     LIMIT 1`,
  );
  if (existing.rows.length > 0) return false;

  await pool.query(
    `INSERT INTO app.jobs (workspace_id, kind, payload, priority)
     VALUES (NULL, 'retention', '{}'::jsonb, 200)`,
  );
  return true;
}
