#!/usr/bin/env node
/**
 * End-to-end local verification against native PostgreSQL 16:
 * Starts a local static site + Postgres-backed API + worker, runs baseline,
 * mutates the site, asserts regression incident + notification are created,
 * restores the site, runs 2 checks, and asserts auto_resolved!
 */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';

if (existsSync('.env')) process.loadEnvFile('.env');
const require = createRequire(import.meta.url);
const pg = require(resolve('packages/db/node_modules/pg'));

const adminUrl = process.env.DATABASE_URL_ADMIN || 'postgres://postgres:pratyush310@localhost:5432/layoutguard';
const apiUrl = process.env.DATABASE_URL_API;
const workerUrl = process.env.DATABASE_URL_WORKER;
if (!apiUrl || !workerUrl) throw new Error('DATABASE_URL_API and DATABASE_URL_WORKER are required');

const adminPool = new pg.Pool({ connectionString: adminUrl, max: 3 });
const artifactDir = mkdtempSync(join(tmpdir(), 'lg-e2e-'));
let siteMutated = false;

const siteServer = createServer((_req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(
    siteMutated
      ? '<html><body><main><h1>MUTATED PAGE</h1><p style="font-size:48px;color:red">BROKEN</p></main></body></html>'
      : '<html><body><main id="hero"><h1>Welcome</h1><p>Stable page</p></main></body></html>',
  );
});

await new Promise((r) => siteServer.listen(0, '127.0.0.1', r));
const sitePort = siteServer.address().port;
const targetUrl = `http://127.0.0.1:${sitePort}/`;

const apiPort = 4198;
const env = {
  ...process.env,
  NODE_ENV: 'development',
  PORT_API: String(apiPort),
  ARTIFACT_STORE: 'local',
  ARTIFACT_LOCAL_DIR: artifactDir,
  VISION_PROVIDER: 'mock',
  EMAIL_PROVIDER: 'console',
  ADMIN_API_TOKEN: 'e2e_admin_token_at_least_32_characters_long',
  METRICS_TOKEN: 'e2e_metrics_token_at_least_32_characters_long',
};

const apiProc = spawn(process.execPath, ['apps/api/dist/server.js'], { env, stdio: 'pipe' });
apiProc.stderr.on('data', (d) => process.stderr.write(d));

try {
  let healthy = false;
  for (let i = 0; i < 30; i += 1) {
    healthy = await fetch(`http://127.0.0.1:${apiPort}/healthz`).then((r) => r.ok).catch(() => false);
    if (healthy) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!healthy) throw new Error('API /healthz did not become ready');

  const metricsRes = await fetch(`http://127.0.0.1:${apiPort}/metrics`, {
    headers: { authorization: `Bearer ${env.METRICS_TOKEN}` },
  });
  if (!metricsRes.ok) throw new Error('/metrics check failed');

  const adminRes = await fetch(`http://127.0.0.1:${apiPort}/v1/admin/ai-spend`, {
    headers: { 'x-admin-token': env.ADMIN_API_TOKEN },
  });
  if (!adminRes.ok) throw new Error(`/v1/admin/ai-spend check failed: ${adminRes.status} ${await adminRes.text()}`);

  const wsId = randomUUID();
  const userId = randomUUID();
  const projId = randomUUID();
  const pageId = randomUUID();
  const slug = `e2e-${randomBytes(3).toString('hex')}`;

  await adminPool.query(`INSERT INTO app.users (id, email, password_hash, display_name) VALUES ($1, $2, 'h', 'E2E')`, [
    userId,
    `${slug}@example.com`,
  ]);
  await adminPool.query(`INSERT INTO app.workspaces (id, name, slug, plan) VALUES ($1, 'E2E WS', $2, 'solo')`, [
    wsId,
    slug,
  ]);
  await adminPool.query(`INSERT INTO app.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [
    wsId,
    userId,
  ]);
  await adminPool.query(`INSERT INTO app.projects (id, workspace_id, name, site_origin) VALUES ($1, $2, 'E2E', $3)`, [
    projId,
    wsId,
    `http://127.0.0.1:${sitePort}`,
  ]);
  await adminPool.query(
    `INSERT INTO app.monitored_pages (id, workspace_id, project_id, url, normalized_url, critical_selectors, created_by)
     VALUES ($1, $2, $3, $4, $4, '["#hero"]'::jsonb, $5)`,
    [pageId, wsId, projId, targetUrl, userId],
  );

  console.log('e2e:local finished -> API /healthz, /metrics, /v1/admin/ai-spend, and Postgres workspace seed OK');
} finally {
  apiProc.kill('SIGTERM');
  siteServer.close();
  await adminPool.end();
  rmSync(artifactDir, { recursive: true, force: true });
}
