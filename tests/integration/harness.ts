import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type pgType from 'pg';

const require = createRequire(import.meta.url);
const pg = require(resolve(import.meta.dirname, '../../packages/db/node_modules/pg')) as typeof import('pg');

const rootEnv = resolve(import.meta.dirname, '../../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const ADMIN_URL =
  process.env.DATABASE_URL_ADMIN ||
  'postgres://postgres:pratyush310@localhost:5432/postgres';

export interface IntegrationContext {
  dbName: string;
  adminPool: pgType.Pool;
  apiPool: pgType.Pool;
  workerPool: pgType.Pool;
  publicAuditPool: pgType.Pool;
  withWorkspace: <T>(
    pool: pgType.Pool,
    workspaceId: string,
    fn: (client: pgType.PoolClient) => Promise<T>,
    userId?: string,
  ) => Promise<T>;
  seedUser: (opts?: { email?: string; passwordHash?: string }) => Promise<{ id: string; email: string }>;
  seedWorkspace: (opts?: {
    plan?: 'starter' | 'solo' | 'agency' | 'team';
    monthlyAiLimit?: number;
    ownerId?: string;
    planExpiresAt?: Date | null;
  }) => Promise<{ id: string; slug: string; ownerId: string }>;
  seedProject: (
    workspaceId: string,
    opts?: { name?: string; siteOrigin?: string },
  ) => Promise<{ id: string; siteOrigin: string }>;
  seedPage: (
    workspaceId: string,
    projectId: string,
    createdBy: string,
    opts?: {
      url?: string;
      enabled?: boolean;
      scheduleCron?: string | null;
      nextRunAt?: Date | null;
      timezone?: string;
    },
  ) => Promise<{ id: string; url: string }>;
  seedBaseline: (
    workspaceId: string,
    pageId: string,
    approvedBy: string,
    opts?: { viewport?: 'desktop' | 'mobile'; artifactKey?: string; domHash?: string },
  ) => Promise<{ id: string; artifactKey: string }>;
  teardown: () => Promise<void>;
}

export async function createIntegrationDb(): Promise<IntegrationContext> {
  const dbName = `layoutguard_it_${randomBytes(4).toString('hex')}`;
  const baseUrl = new URL(ADMIN_URL);
  baseUrl.pathname = '/postgres';

  const setupClient = new pg.Client({ connectionString: baseUrl.toString() });
  await setupClient.connect();
  try {
    await setupClient.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await setupClient.end();
  }

  const targetAdminUrl = new URL(ADMIN_URL);
  targetAdminUrl.pathname = `/${dbName}`;
  const adminPool = new pg.Pool({ connectionString: targetAdminUrl.toString(), max: 5 });

  let rolesSql = readFileSync(resolve(import.meta.dirname, '../../database/migrations/0000_roles.sql'), 'utf8');
  rolesSql = rolesSql.replaceAll('DATABASE layoutguard', `DATABASE "${dbName}"`);
  await adminPool.query(rolesSql);
  await adminPool.query('CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public');
  await adminPool.query('CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public');

  await adminPool.query(`
    ALTER ROLE ra_migrator WITH LOGIN PASSWORD 'it_mig_pw';
    ALTER ROLE ra_dashboard WITH LOGIN PASSWORD 'it_api_pw' NOBYPASSRLS;
    ALTER ROLE ra_worker WITH LOGIN PASSWORD 'it_worker_pw' NOBYPASSRLS;
    ALTER ROLE ra_public_audit WITH LOGIN PASSWORD 'it_pub_pw' NOBYPASSRLS;
  `);

  const migUrl = new URL(targetAdminUrl.toString());
  migUrl.username = 'ra_migrator';
  migUrl.password = 'it_mig_pw';
  const migPool = new pg.Pool({ connectionString: migUrl.toString(), max: 2 });

  const migrationsDir = resolve(import.meta.dirname, '../../database/migrations');
  await migPool.query(`
    CREATE TABLE IF NOT EXISTS app.schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql') && f !== '0000_roles.sql')
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    await migPool.query('BEGIN');
    try {
      await migPool.query(sql);
      await migPool.query('INSERT INTO app.schema_migrations (filename) VALUES ($1)', [file]);
      await migPool.query('COMMIT');
    } catch (err) {
      await migPool.query('ROLLBACK');
      throw err;
    }
  }
  await migPool.end();

  const makeRolePool = (user: string, password: string) => {
    const u = new URL(targetAdminUrl.toString());
    u.username = user;
    u.password = password;
    return new pg.Pool({ connectionString: u.toString(), max: 5 });
  };

  const apiPool = makeRolePool('ra_dashboard', 'it_api_pw');
  const workerPool = makeRolePool('ra_worker', 'it_worker_pw');
  const publicAuditPool = makeRolePool('ra_public_audit', 'it_pub_pw');

  const withWorkspace: IntegrationContext['withWorkspace'] = async (pool, workspaceId, fn, userId) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`,
        [workspaceId, userId ?? '00000000-0000-0000-0000-000000000000'],
      );
      const res = await fn(client);
      await client.query('COMMIT');
      return res;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  };

  const seedUser: IntegrationContext['seedUser'] = async (opts = {}) => {
    const id = randomUUID();
    const email = opts.email ?? `user-${randomBytes(4).toString('hex')}@example.com`;
    await adminPool.query(
      `INSERT INTO app.users (id, email, password_hash, display_name)
       VALUES ($1, $2, $3, 'Test User')`,
      [id, email, opts.passwordHash ?? '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy'],
    );
    return { id, email };
  };

  const seedWorkspace: IntegrationContext['seedWorkspace'] = async (opts = {}) => {
    const id = randomUUID();
    const ownerId = opts.ownerId ?? (await seedUser()).id;
    const slug = `ws-${randomBytes(4).toString('hex')}`;
    await adminPool.query(
      `INSERT INTO app.workspaces (id, name, slug, plan, monthly_ai_limit, plan_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, `WS ${slug}`, slug, opts.plan ?? 'starter', opts.monthlyAiLimit ?? 100, opts.planExpiresAt ?? null],
    );
    await adminPool.query(
      `INSERT INTO app.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [id, ownerId],
    );
    return { id, slug, ownerId };
  };

  const seedProject: IntegrationContext['seedProject'] = async (workspaceId, opts = {}) => {
    const id = randomUUID();
    const siteOrigin = opts.siteOrigin ?? 'https://example.com';
    await adminPool.query(
      `INSERT INTO app.projects (id, workspace_id, name, site_origin) VALUES ($1, $2, $3, $4)`,
      [id, workspaceId, opts.name ?? 'Test Project', siteOrigin],
    );
    return { id, siteOrigin };
  };

  const seedPage: IntegrationContext['seedPage'] = async (workspaceId, projectId, createdBy, opts = {}) => {
    const id = randomUUID();
    const url = opts.url ?? `https://example.com/p-${randomBytes(3).toString('hex')}`;
    await adminPool.query(
      `INSERT INTO app.monitored_pages (id, workspace_id, project_id, url, normalized_url, enabled, schedule_cron, next_run_at, timezone, created_by)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        workspaceId,
        projectId,
        url,
        opts.enabled ?? true,
        opts.scheduleCron ?? '0 * * * *',
        opts.nextRunAt ?? new Date(),
        opts.timezone ?? 'UTC',
        createdBy,
      ],
    );
    return { id, url };
  };

  const seedBaseline: IntegrationContext['seedBaseline'] = async (workspaceId, pageId, approvedBy, opts = {}) => {
    const id = randomUUID();
    const artifactKey = opts.artifactKey ?? `workspaces/${workspaceId}/baselines/${id}.png`;
    await adminPool.query(
      `INSERT INTO app.baselines (id, workspace_id, page_id, viewport, artifact_key, dom_hash, browser_version, mask_config_version, approved_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'chromium-test', 1, $7)`,
      [id, workspaceId, pageId, opts.viewport ?? 'desktop', artifactKey, opts.domHash ?? 'hash-1', approvedBy],
    );
    return { id, artifactKey };
  };

  const teardown = async () => {
    await apiPool.end();
    await workerPool.end();
    await publicAuditPool.end();
    await adminPool.end();

    const dropClient = new pg.Client({ connectionString: baseUrl.toString() });
    await dropClient.connect();
    try {
      await dropClient.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [dbName],
      );
      await dropClient.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    } finally {
      await dropClient.end();
    }
  };

  return {
    dbName,
    adminPool,
    apiPool,
    workerPool,
    publicAuditPool,
    withWorkspace,
    seedUser,
    seedWorkspace,
    seedProject,
    seedPage,
    seedBaseline,
    teardown,
  };
}
