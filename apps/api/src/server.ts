import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { createArtifactStore } from '@layoutguard/browser';
import { loadEnv } from '@layoutguard/config';
import { createRolePool } from '@layoutguard/db';
import { createApp } from './app.js';
import { createEmailSender } from './lib/mailer.js';

const rootEnv = resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const rawEnv = loadEnv();
const repoRoot = resolve(import.meta.dirname, '../../..');
const env =
  rawEnv.ARTIFACT_STORE === 'local' && !isAbsolute(rawEnv.ARTIFACT_LOCAL_DIR)
    ? { ...rawEnv, ARTIFACT_LOCAL_DIR: resolve(repoRoot, rawEnv.ARTIFACT_LOCAL_DIR) }
    : rawEnv;
const dashboardPool = createRolePool(env.DATABASE_URL_API, 15);
const publicAuditPool = createRolePool(
  env.DATABASE_URL_PUBLIC_AUDIT ?? env.DATABASE_URL_API,
  5,
);
const mailer = createEmailSender(env);
const artifacts = createArtifactStore(env);

const app = createApp({
  env,
  dashboardPool,
  publicAuditPool,
  mailer,
  artifacts,
});

const server = app.listen(env.PORT_API, () => {
  console.log(`LayoutGuard API listening on port ${env.PORT_API}`);
});

async function shutdown() {
  server.close(async () => {
    await dashboardPool.end();
    await publicAuditPool.end();
    process.exit(0);
  });
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
