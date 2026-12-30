import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const require = createRequire(import.meta.url);
const pg = require(resolve('packages/db/node_modules/pg'));

function parseUrl(raw, name) {
  if (!raw) throw new Error(`${name} is required in environment or .env`);
  return new URL(raw);
}

const adminUrl = parseUrl(process.env.DATABASE_URL_ADMIN, 'DATABASE_URL_ADMIN');
const targetDb = adminUrl.pathname.replace(/^\//, '') || 'layoutguard';
const maintenanceUrl = new URL(adminUrl.toString());
maintenanceUrl.pathname = '/postgres';

async function main() {
  const adminClient = new pg.Client({ connectionString: maintenanceUrl.toString() });
  await adminClient.connect();
  try {
    const dbCheck = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [targetDb]);
    if (dbCheck.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE "${targetDb.replaceAll('"', '""')}"`);
      console.log(`Created database "${targetDb}".`);
    } else {
      console.log(`Database "${targetDb}" already exists.`);
    }
  } finally {
    await adminClient.end();
  }

  const targetClient = new pg.Client({ connectionString: adminUrl.toString() });
  await targetClient.connect();
  try {
    let rolesSql = readFileSync(resolve('database/migrations/0000_roles.sql'), 'utf8');
    rolesSql = rolesSql.replaceAll('DATABASE layoutguard', `DATABASE "${targetDb.replaceAll('"', '""')}"`);
    // On managed Postgres (e.g. Neon) the admin role is not a superuser, so grant ra_migrator
    // membership to current_user right before CREATE SCHEMA ... AUTHORIZATION ra_migrator.
    rolesSql = rolesSql.replace(
      'CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION ra_migrator;',
      () =>
        `DO $$ BEGIN EXECUTE format('GRANT ra_migrator TO %I', current_user); EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;\nCREATE SCHEMA IF NOT EXISTS app AUTHORIZATION ra_migrator;`,
    );
    await targetClient.query(rolesSql);
    await targetClient.query('CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public');
    await targetClient.query('CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public');

    const roleMap = [
      ['ra_migrator', process.env.DATABASE_URL_MIGRATOR],
      ['ra_dashboard', process.env.DATABASE_URL_API],
      ['ra_worker', process.env.DATABASE_URL_WORKER],
      ['ra_public_audit', process.env.DATABASE_URL_PUBLIC_AUDIT],
    ];
    for (const [role, connStr] of roleMap) {
      if (!connStr) continue;
      const pw = decodeURIComponent(new URL(connStr).password);
      if (pw) {
        await targetClient.query(`ALTER ROLE ${role} WITH LOGIN PASSWORD '${pw.replaceAll("'", "''")}'`);
      }
    }
    console.log('Roles ensured and login passwords synchronized.');
  } finally {
    await targetClient.end();
  }

  console.log('Running migrations via @layoutguard/db...');
  execFileSync(process.execPath, [resolve('packages/db/dist/migrate.js')], {
    stdio: 'inherit',
    env: { ...process.env, MIGRATIONS_DIR: resolve('database/migrations') },
  });
  console.log('db:setup completed.');
}

main().catch((err) => {
  console.error('db:setup failed:', err.message);
  process.exit(1);
});
