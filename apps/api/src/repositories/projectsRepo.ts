import type { PoolClient } from 'pg';

export interface CreatePageInput {
  workspaceId: string;
  projectId: string;
  url: string;
  normalizedUrl: string;
  label: string | null;
  scheduleCron: string | null;
  timezone: string;
  maskSelectors: string[];
  criticalSelectors: string[];
  thresholdPct: number;
  approvedBy: string;
}

export async function insertProject(
  client: PoolClient,
  workspaceId: string,
  name: string,
  siteOrigin: string,
) {
  const r = await client.query(
    `INSERT INTO app.projects (workspace_id, name, site_origin)
     VALUES ($1, $2, $3)
     RETURNING id, workspace_id, name, site_origin, created_at`,
    [workspaceId, name, siteOrigin],
  );
  return r.rows[0] ?? null;
}

export async function listProjects(client: PoolClient, workspaceId: string) {
  const r = await client.query(
    `SELECT id, workspace_id, name, site_origin, created_at, archived_at
     FROM app.projects
     WHERE workspace_id = $1 AND archived_at IS NULL
     ORDER BY created_at DESC LIMIT 100`,
    [workspaceId],
  );
  return r.rows;
}

export async function findProjectById(client: PoolClient, projectId: string) {
  const r = await client.query(
    'SELECT id, workspace_id, name, site_origin, created_at, archived_at FROM app.projects WHERE id = $1',
    [projectId],
  );
  return r.rows[0] ?? null;
}

export async function updateProject(
  client: PoolClient,
  projectId: string,
  name: string | null,
  archived: boolean | null,
) {
  const r = await client.query(
    `UPDATE app.projects
     SET name = COALESCE($2, name),
         archived_at = CASE WHEN $3::boolean IS TRUE THEN now()
                            WHEN $3::boolean IS FALSE THEN NULL
                            ELSE archived_at END
     WHERE id = $1
     RETURNING id, workspace_id, name, site_origin, archived_at`,
    [projectId, name, archived],
  );
  return r.rows[0] ?? null;
}

export async function createMonitoredPageWithBaselineJob(
  client: PoolClient,
  input: CreatePageInput,
) {
  const pageRes = await client.query<{ id: string }>(
    `INSERT INTO app.monitored_pages
       (workspace_id, project_id, url, normalized_url, label, schedule_cron, next_run_at, timezone, mask_selectors, critical_selectors, threshold_pct)
     VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 IS NOT NULL THEN now() + interval '24 hours' ELSE NULL END, $7, $8::jsonb, $9::jsonb, $10)
     RETURNING id`,
    [
      input.workspaceId,
      input.projectId,
      input.url,
      input.normalizedUrl,
      input.label,
      input.scheduleCron,
      input.timezone,
      JSON.stringify(input.maskSelectors),
      JSON.stringify(input.criticalSelectors),
      input.thresholdPct,
    ],
  );
  const pageId = pageRes.rows[0]?.id;
  if (!pageId) return null;

  const runRes = await client.query<{ id: string }>(
    `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
     VALUES ($1, $2, 'queued', 'manual')
     RETURNING id`,
    [input.workspaceId, pageId],
  );
  const runId = runRes.rows[0]!.id;

  await client.query(
    `INSERT INTO app.jobs (workspace_id, kind, payload, priority)
     VALUES ($1, 'check', $2::jsonb, 50)`,
    [input.workspaceId, JSON.stringify({ runId, pageId, isBaseline: true, approvedBy: input.approvedBy })],
  );

  return { pageId, initialRunId: runId, status: 'queued' as const };
}

export async function listMonitoredPages(client: PoolClient, workspaceId: string) {
  const r = await client.query(
    `SELECT id, project_id, url, label, enabled, schedule_cron, threshold_pct, config_version, created_at
     FROM app.monitored_pages
     WHERE workspace_id = $1
     ORDER BY created_at DESC LIMIT 100`,
    [workspaceId],
  );
  return r.rows;
}

export async function findMonitoredPageById(client: PoolClient, pageId: string) {
  const r = await client.query('SELECT * FROM app.monitored_pages WHERE id = $1', [pageId]);
  return r.rows[0] ?? null;
}

export async function enqueueManualPageCheck(
  client: PoolClient,
  workspaceId: string,
  pageId: string,
) {
  const pageCheck = await client.query<{ id: string }>(
    'SELECT id FROM app.monitored_pages WHERE id = $1 AND enabled = true',
    [pageId],
  );
  if (!pageCheck.rows[0]) return null;

  const runRes = await client.query<{ id: string }>(
    `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
     VALUES ($1, $2, 'queued', 'manual')
     RETURNING id`,
    [workspaceId, pageId],
  );
  const runId = runRes.rows[0]!.id;

  await client.query(
    `INSERT INTO app.jobs (workspace_id, kind, payload, priority)
     VALUES ($1, 'check', $2::jsonb, 40)`,
    [workspaceId, JSON.stringify({ runId, pageId, isBaseline: false })],
  );
  return { runId, status: 'queued' as const };
}

export async function bulkImportSitemapPages(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  urls: string[],
  approvedBy: string,
) {
  let imported = 0;
  for (const url of urls) {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO app.monitored_pages (workspace_id, project_id, url, normalized_url)
       VALUES ($1, $2, $3, $3)
       ON CONFLICT (workspace_id, normalized_url) DO NOTHING
       RETURNING id`,
      [workspaceId, projectId, url],
    );
    const pageId = ins.rows[0]?.id;
    if (!pageId) continue;

    const runRes = await client.query<{ id: string }>(
      `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
       VALUES ($1, $2, 'queued', 'manual')
       RETURNING id`,
      [workspaceId, pageId],
    );
    const runId = runRes.rows[0]!.id;

    await client.query(
      `INSERT INTO app.jobs (workspace_id, kind, payload, priority)
       VALUES ($1, 'check', $2::jsonb, 60)`,
      [workspaceId, JSON.stringify({ runId, pageId, isBaseline: true, approvedBy })],
    );
    imported += 1;
  }
  return { imported, skipped: urls.length - imported };
}

export async function enqueueAllProjectChecks(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
) {
  const pages = await client.query<{ id: string }>(
    'SELECT id FROM app.monitored_pages WHERE project_id = $1 AND enabled = true',
    [projectId],
  );
  let queued = 0;
  for (const page of pages.rows) {
    const runRes = await client.query<{ id: string }>(
      `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
       VALUES ($1, $2, 'queued', 'manual')
       RETURNING id`,
      [workspaceId, page.id],
    );
    const runId = runRes.rows[0]!.id;
    await client.query(
      `INSERT INTO app.jobs (workspace_id, kind, payload, priority)
       VALUES ($1, 'check', $2::jsonb, 45)`,
      [workspaceId, JSON.stringify({ runId, pageId: page.id, isBaseline: false })],
    );
    queued += 1;
  }
  return { queued };
}
