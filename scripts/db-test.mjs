import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const require = createRequire(import.meta.url);
const pg = require(resolve('packages/db/node_modules/pg'));

const testDb = 'layoutguard_test';
const rawAdmin = process.env.DATABASE_URL_ADMIN ?? 'postgresql://postgres:postgres@localhost:5432/layoutguard';
const adminUrl = new URL(rawAdmin);
const maintenanceUrl = new URL(adminUrl.toString());
maintenanceUrl.pathname = '/postgres';
const testUrl = new URL(adminUrl.toString());
testUrl.pathname = `/${testDb}`;

async function main() {
  const adminClient = new pg.Client({ connectionString: maintenanceUrl.toString() });
  await adminClient.connect();
  try {
    await adminClient.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [testDb],
    );
    await adminClient.query(`DROP DATABASE IF EXISTS ${testDb}`);
    await adminClient.query(`CREATE DATABASE ${testDb}`);
  } finally {
    await adminClient.end();
  }

  const testClient = new pg.Client({ connectionString: testUrl.toString() });
  testClient.on('notice', (msg) => {
    if (msg.message) console.log(`NOTICE: ${msg.message}`);
  });
  await testClient.connect();

  try {
    const migrationsDir = resolve('database/migrations');
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      let sql = readFileSync(join(migrationsDir, file), 'utf8');
      sql = sql.replaceAll('DATABASE layoutguard', `DATABASE ${testDb}`);
      await testClient.query(sql);
      console.log(`Applied ${file}`);
    }

    const testSql = readFileSync(resolve('database/tests/tests.sql'), 'utf8');
    await testClient.query(testSql);
    console.log('SQL test suite completed successfully.');
  } finally {
    await testClient.end();
    const cleanup = new pg.Client({ connectionString: maintenanceUrl.toString() });
    await cleanup.connect();
    try {
      await cleanup.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
        [testDb],
      );
      await cleanup.query(`DROP DATABASE IF EXISTS ${testDb}`);
    } finally {
      await cleanup.end();
    }
  }
}

main().catch((err) => {
  console.error('db:test failed:', err.message);
  process.exit(1);
});
