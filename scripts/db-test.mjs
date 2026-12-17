import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const container = process.env.PG_CONTAINER ?? 'layoutguard-postgres';
const dbUser = process.env.PG_SUPERUSER ?? 'postgres';
const testDb = 'layoutguard_test';
const localPsql = 'C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe';

const useLocalPsql = process.env.PG_MODE === 'local' || (process.env.PG_MODE !== 'docker' && existsSync(localPsql));

function runPsql(sql, db = 'postgres') {
  if (useLocalPsql) {
    return execFileSync(
      localPsql,
      ['-h', 'localhost', '-p', process.env.PG_PORT ?? '5432', '-v', 'ON_ERROR_STOP=1', '-U', dbUser, '-d', db],
      { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
  }
  return execFileSync(
    'docker',
    ['exec', '-i', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', dbUser, '-d', db],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
}

const migrationFiles = [
  'database/migrations/0000_roles.sql',
  'database/migrations/0001_schema.sql',
  'database/migrations/0002_functions.sql',
  'database/migrations/0003_rls_grants.sql',
  'database/migrations/0004_webhook_trigger_fn.sql',
];

console.log(`Mode: ${useLocalPsql ? 'local psql' : `docker (${container})`}`);
console.log(`Recreating scratch database ${testDb}...`);
runPsql(`DROP DATABASE IF EXISTS ${testDb}; CREATE DATABASE ${testDb};`);

for (const file of migrationFiles) {
  console.log(`Applying ${file}...`);
  let sql = readFileSync(resolve(file), 'utf8');
  sql = sql.replaceAll('DATABASE layoutguard', `DATABASE ${testDb}`);
  runPsql(sql, testDb);
}

console.log('Running database/tests/tests.sql...');
const testSql = readFileSync(resolve('database/tests/tests.sql'), 'utf8');
const output = runPsql(testSql, testDb);
console.log(output);
runPsql(`DROP DATABASE IF EXISTS ${testDb};`);
console.log('SQL test suite completed successfully.');
