import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const container = process.env.PG_CONTAINER ?? 'layoutguard-postgres';
const dbUser = process.env.PG_SUPERUSER ?? 'postgres';
const dbName = process.env.PG_DB ?? 'layoutguard';
const localPsql = 'C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe';

const useLocalPsql = process.env.PG_MODE === 'local' || (process.env.PG_MODE !== 'docker' && existsSync(localPsql));

function runPsql(sql, db = dbName) {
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

console.log(`Mode: ${useLocalPsql ? 'local psql' : `docker (${container})`}`);
console.log(`Ensuring database ${dbName} exists...`);
const existsOut = runPsql(`SELECT 1 FROM pg_database WHERE datname = '${dbName}';`, 'postgres');
if (!existsOut.includes('1')) {
  runPsql(`CREATE DATABASE ${dbName};`, 'postgres');
}

console.log('Applying roles and enabling local dev LOGIN passwords...');
runPsql(readFileSync(resolve('database/migrations/0000_roles.sql'), 'utf8'));
runPsql(`
  ALTER ROLE ra_migrator LOGIN PASSWORD 'dev_migrator_pw_change_me';
  ALTER ROLE ra_dashboard LOGIN PASSWORD 'dev_dashboard_pw_change_me';
  ALTER ROLE ra_worker LOGIN PASSWORD 'dev_worker_pw_change_me';
  ALTER ROLE ra_public_audit LOGIN PASSWORD 'dev_public_audit_pw_change_me';
`);

for (const file of [
  'database/migrations/0001_schema.sql',
  'database/migrations/0002_functions.sql',
  'database/migrations/0003_rls_grants.sql',
  'database/migrations/0004_webhook_trigger_fn.sql',
  'database/migrations/0005_google_oauth.sql',
  'database/migrations/0006_billing.sql',
]) {
  console.log(`Applying ${file}...`);
  runPsql(readFileSync(resolve(file), 'utf8'));
}

console.log('Local PostgreSQL bootstrap complete.');
