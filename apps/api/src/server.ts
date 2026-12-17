import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { LocalArtifactStore } from '@layoutguard/browser';
import { loadEnv } from '@layoutguard/config';
import { createRolePool } from '@layoutguard/db';
import { createApp } from './app.js';
import { createEmailSender } from './lib/mailer.js';

const rootEnv = resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const env = loadEnv();
const dashboardPool = createRolePool(env.DATABASE_URL_API, 15);
const publicAuditPool = createRolePool(
  env.DATABASE_URL_PUBLIC_AUDIT ?? env.DATABASE_URL_API,
  5,
);
const mailer = createEmailSender(env);
const artifacts = new LocalArtifactStore(env.ARTIFACT_LOCAL_DIR);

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
