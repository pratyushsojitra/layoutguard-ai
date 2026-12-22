#!/usr/bin/env node
/**
 * Restore drill script:
 * Downloads/reads the latest encrypted backup, decrypts AES-256-GCM, and runs `pg_restore --list`
 * to verify archive integrity without mutating production databases.
 */
import { execFileSync } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createArtifactStore } from '../packages/browser/dist/storage.js';

const rootEnv = resolve(import.meta.dirname, '../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const latestPath = resolve(import.meta.dirname, '../.data/backups/LATEST');
const keyName = process.argv[2] || (existsSync(latestPath) ? readFileSync(latestPath, 'utf8').trim() : '');
const keyB64 = process.env.BACKUP_ENCRYPTION_KEY || process.env.CHANNEL_ENCRYPTION_KEY_V1;
if (!keyName || !keyB64) {
  console.error('Missing backup key name or BACKUP_ENCRYPTION_KEY');
  process.exit(1);
}

const key = Buffer.from(keyB64, 'base64');
const store = createArtifactStore({
  ARTIFACT_STORE: process.env.ARTIFACT_STORE || 'local',
  ARTIFACT_LOCAL_DIR: process.env.ARTIFACT_LOCAL_DIR || './.data/artifacts',
  R2_ENDPOINT: process.env.R2_ENDPOINT,
  R2_BUCKET: process.env.R2_BUCKET,
  R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
});

const enc = await store.getObject(keyName);
const nonce = enc.subarray(0, 12);
const authTag = enc.subarray(enc.byteLength - 16);
const ciphertext = enc.subarray(12, enc.byteLength - 16);
const decipher = createDecipheriv('aes-256-gcm', key, nonce);
decipher.setAuthTag(authTag);
const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

const tmpOut = resolve(import.meta.dirname, '../.data/backups/restore-drill.dump');
writeFileSync(tmpOut, plaintext);
try {
  execFileSync('pg_restore', ['--list', tmpOut], { stdio: 'inherit' });
  console.log(`Restore drill passed for ${keyName}`);
} finally {
  if (existsSync(tmpOut)) unlinkSync(tmpOut);
}
