#!/usr/bin/env node
/**
 * Native PostgreSQL backup script:
 * 1. Runs pg_dump --format=custom
 * 2. Encrypts with AES-256-GCM (BACKUP_ENCRYPTION_KEY, base64 32 bytes)
 * 3. Uploads to R2 (or local backup dir if ARTIFACT_STORE=local)
 * 4. Enforces retention: 14 daily + 8 weekly backups
 */
import { execFileSync } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createArtifactStore } from '../packages/browser/dist/storage.js';

const rootEnv = resolve(import.meta.dirname, '../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const dbUrl = process.env.DATABASE_URL_ADMIN || process.env.DATABASE_URL_API;
const keyB64 = process.env.BACKUP_ENCRYPTION_KEY || process.env.CHANNEL_ENCRYPTION_KEY_V1;
if (!dbUrl || !keyB64) {
  console.error('Missing DATABASE_URL_ADMIN/DATABASE_URL_API or BACKUP_ENCRYPTION_KEY');
  process.exit(1);
}

const key = Buffer.from(keyB64, 'base64');
if (key.byteLength !== 32) {
  console.error('BACKUP_ENCRYPTION_KEY must decode to 32 bytes');
  process.exit(1);
}

const now = new Date();
const stamp = now.toISOString().slice(0, 10);
const isWeekly = now.getUTCDay() === 0;
const prefix = isWeekly ? 'weekly' : 'daily';
const tmpDump = resolve(import.meta.dirname, `../.data/backups/layoutguard-${stamp}.dump`);
mkdirSync(resolve(tmpDump, '..'), { recursive: true });

execFileSync('pg_dump', ['--format=custom', '--no-owner', '--file', tmpDump, dbUrl], { stdio: 'inherit' });
const plaintext = readFileSync(tmpDump);
const nonce = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', key, nonce);
const encrypted = Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
unlinkSync(tmpDump);

const keyName = `backups/${prefix}/layoutguard-${stamp}.dump.enc`;
const store = createArtifactStore({
  ARTIFACT_STORE: process.env.ARTIFACT_STORE || 'local',
  ARTIFACT_LOCAL_DIR: process.env.ARTIFACT_LOCAL_DIR || './.data/artifacts',
  R2_ENDPOINT: process.env.R2_ENDPOINT,
  R2_BUCKET: process.env.R2_BUCKET,
  R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
});

await store.putObject(keyName, encrypted, 'application/octet-stream');

// Local retention pruning (14 daily, 8 weekly) when using local store
const localBackupDir = resolve(process.env.ARTIFACT_LOCAL_DIR || './.data/artifacts', 'backups', prefix);
if (existsSync(localBackupDir)) {
  const keepCount = isWeekly ? 8 : 14;
  const files = readdirSync(localBackupDir).sort().reverse();
  for (const f of files.slice(keepCount)) {
    unlinkSync(resolve(localBackupDir, f));
  }
}

writeFileSync(resolve(import.meta.dirname, '../.data/backups/LATEST'), keyName, 'utf8');
console.log(`Backup completed: ${keyName} (${encrypted.byteLength} bytes)`);
