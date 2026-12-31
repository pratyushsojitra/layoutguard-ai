import type { PoolClient } from 'pg';

export async function listCheckRuns(client: PoolClient, workspaceId: string) {
  const r = await client.query(
    `SELECT id, page_id, status, failure_code, trigger_source, pixel_diff_pct, dom_changed,
            new_console_errors, critical_network_failures, ai_called, ai_model,
            diagnostics, started_at, finished_at, created_at
     FROM app.check_runs
     WHERE workspace_id = $1
     ORDER BY created_at DESC LIMIT 100`,
    [workspaceId],
  );
  return r.rows;
}

export async function findCheckRunById(client: PoolClient, runId: string) {
  const r = await client.query('SELECT * FROM app.check_runs WHERE id = $1', [runId]);
  return r.rows[0] ?? null;
}

export async function listVisualDiffsByRun(client: PoolClient, runId: string) {
  const r = await client.query(
    `SELECT id, run_id, viewport, baseline_artifact_key, current_artifact_key,
            diff_artifact_key, pixel_diff_pct, findings, created_at
     FROM app.visual_diffs WHERE run_id = $1`,
    [runId],
  );
  return r.rows;
}

export async function findArtifactKey(
  client: PoolClient,
  runId: string,
  viewport: 'desktop' | 'mobile',
  kind: 'baseline' | 'current' | 'diff',
) {
  const r = await client.query<{
    baseline_artifact_key: string;
    current_artifact_key: string;
    diff_artifact_key: string | null;
  }>(
    'SELECT baseline_artifact_key, current_artifact_key, diff_artifact_key FROM app.visual_diffs WHERE run_id = $1 AND viewport = $2',
    [runId, viewport],
  );
  const row = r.rows[0];
  if (!row) return null;
  if (kind === 'baseline') return row.baseline_artifact_key;
  if (kind === 'current') return row.current_artifact_key;
  return row.diff_artifact_key;
}

export async function listIncidents(client: PoolClient, workspaceId: string) {
  const r = await client.query(
    'SELECT * FROM app.incidents WHERE workspace_id = $1 ORDER BY opened_at DESC LIMIT 100',
    [workspaceId],
  );
  return r.rows;
}

export async function acknowledgeIncident(client: PoolClient, incidentId: string) {
  const r = await client.query(
    `UPDATE app.incidents SET status = 'acknowledged'
     WHERE id = $1 AND status = 'open'
     RETURNING *`,
    [incidentId],
  );
  return r.rows[0] ?? null;
}

export async function markIncidentFixed(client: PoolClient, incidentId: string) {
  const r = await client.query(
    `UPDATE app.incidents SET status = 'fixed', resolved_at = now()
     WHERE id = $1 AND status IN ('open', 'acknowledged')
     RETURNING *`,
    [incidentId],
  );
  return r.rows[0] ?? null;
}

export async function approveBaselineFromIncident(
  client: PoolClient,
  workspaceId: string,
  incidentId: string,
  runId: string,
  viewports: Array<'desktop' | 'mobile'>,
  userId: string,
) {
  const inc = await client.query<{ page_id: string }>(
    'SELECT page_id FROM app.incidents WHERE id = $1',
    [incidentId],
  );
  const pageId = inc.rows[0]?.page_id;
  if (!pageId) return null;

  for (const vp of viewports) {
    const diff = await client.query<{ current_artifact_key: string }>(
      'SELECT current_artifact_key FROM app.visual_diffs WHERE run_id = $1 AND viewport = $2',
      [runId, vp],
    );
    const currentKey = diff.rows[0]?.current_artifact_key;
    if (!currentKey) continue;

    const prev = await client.query<{ id: string }>(
      'SELECT id FROM app.baselines WHERE page_id = $1 AND viewport = $2 ORDER BY approved_at DESC LIMIT 1',
      [pageId, vp],
    );

    await client.query(
      `INSERT INTO app.baselines
         (workspace_id, page_id, viewport, artifact_key, dom_hash, browser_version, mask_config_version, approved_by, supersedes_id)
       VALUES ($1, $2, $3, $4, 'approved-from-diff', 'playwright', 1, $5, $6)`,
      [workspaceId, pageId, vp, currentKey, userId, prev.rows[0]?.id ?? null],
    );
  }

  const upd = await client.query(
    `UPDATE app.incidents SET status = 'baseline_approved', resolved_at = now()
     WHERE id = $1 RETURNING *`,
    [incidentId],
  );

  await client.query(
    `INSERT INTO app.audit_logs (workspace_id, actor_user_id, action, resource_type, resource_id)
     VALUES ($1, $2, 'baseline.approved', 'incident', $3)`,
    [workspaceId, userId, incidentId],
  );
  return upd.rows[0] ?? null;
}
