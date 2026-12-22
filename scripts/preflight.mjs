#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { loadEnv } from '../packages/config/dist/index.js';
import { createArtifactStore, IsolatedBrowserRunner, SsrfForwardingProxy } from '../packages/browser/dist/index.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const env = loadEnv();
const require = createRequire(import.meta.url);
const pg = require(resolve('packages/db/node_modules/pg'));

async function main() {
  // 1. Check DB roles are not superuser/BYPASSRLS
  for (const [name, url] of [
    ['DATABASE_URL_API', env.DATABASE_URL_API],
    ['DATABASE_URL_WORKER', env.DATABASE_URL_WORKER],
  ]) {
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    try {
      const r = await pool.query(
        `SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      );
      const row = r.rows[0];
      if (!row || row.rolsuper || row.rolbypassrls) {
        throw new Error(`${name} role ${row?.current_user} must NOT be superuser or BYPASSRLS`);
      }
    } finally {
      await pool.end();
    }
  }

  // 2. Artifact store write/read/delete round-trip
  const store = createArtifactStore(env);
  const probeKey = `preflight/probe-${Date.now()}.txt`;
  const payload = Buffer.from('preflight-ok', 'utf8');
  await store.putObject(probeKey, payload, 'text/plain');
  const got = await store.getObject(probeKey);
  if (!got.equals(payload)) throw new Error('ArtifactStore round-trip mismatch');
  await store.deleteObject(probeKey);

  // 3. Proxy bind + Chromium launch
  const proxy = new SsrfForwardingProxy({ allowPrivateForTests: true });
  await proxy.start();
  await proxy.stop();

  const runner = new IsolatedBrowserRunner(1);
  await runner.close();

  if (env.NODE_ENV === 'production' && process.platform === 'linux') {
    console.warn('[preflight] Ensure nftables egress rules are active for layoutguard-worker OS user.');
  }
  console.log('Preflight checks passed.');
}

main().catch((err) => {
  console.error('Preflight failed:', err);
  process.exit(1);
});
