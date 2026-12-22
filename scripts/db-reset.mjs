import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const require = createRequire(import.meta.url);
const pg = require(resolve('packages/db/node_modules/pg'));

const rawAdmin = process.env.DATABASE_URL_ADMIN;
if (!rawAdmin) {
  console.error('DATABASE_URL_ADMIN is required');
  process.exit(1);
}

const adminUrl = new URL(rawAdmin);
const targetDb = adminUrl.pathname.replace(/^\//, '') || 'layoutguard';
const maintenanceUrl = new URL(adminUrl.toString());
maintenanceUrl.pathname = '/postgres';

async function main() {
  const client = new pg.Client({ connectionString: maintenanceUrl.toString() });
  await client.connect();
  try {
    await client.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [targetDb],
    );
    await client.query(`DROP DATABASE IF EXISTS "${targetDb.replaceAll('"', '""')}"`);
    console.log(`Dropped database "${targetDb}".`);
  } finally {
    await client.end();
  }

  execFileSync('node', [resolve('scripts/db-setup.mjs')], { stdio: 'inherit' });
}

main().catch((err) => {
  console.error('db:reset failed:', err.message);
  process.exit(1);
});
