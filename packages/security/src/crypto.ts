import { createCipheriv, createDecipheriv, createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface EncryptedPayload {
  ciphertext: Buffer;
  nonce: Buffer;
  keyVersion: number;
}

/**
 * Encrypts a JSON-serializable object using AES-256-GCM with a random 12-byte nonce
 * and Authenticated Additional Data (AAD) so ciphertext cannot be transplanted across tenants.
 */
export function encryptJson(
  data: unknown,
  keyBase64: string,
  aad: string,
  keyVersion = 1,
): EncryptedPayload {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.byteLength !== 32) {
    throw new Error('Encryption key must decode to 32 bytes');
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));

  const plaintext = Buffer.from(JSON.stringify(data), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: Buffer.concat([encrypted, authTag]),
    nonce,
    keyVersion,
  };
}

/**
 * Decrypts an AES-256-GCM payload produced by encryptJson and verifies its AAD tag.
 */
export function decryptJson<T>(
  ciphertextWithTag: Buffer,
  nonce: Buffer,
  keyBase64: string,
  aad: string,
): T {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.byteLength !== 32) {
    throw new Error('Encryption key must decode to 32 bytes');
  }
  if (nonce.byteLength !== 12) {
    throw new Error('Nonce must be 12 bytes');
  }
  if (ciphertextWithTag.byteLength < 16) {
    throw new Error('Ciphertext too short');
  }

  const encrypted = ciphertextWithTag.subarray(0, ciphertextWithTag.byteLength - 16);
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.byteLength - 16);

  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8')) as T;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Buffer(input: string | Buffer): Buffer {
  return createHash('sha256').update(input).digest();
}

export function hmacSha256Base64Url(secret: string | Buffer, data: string | Buffer): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

export function constantTimeEqual(a: string | Buffer, b: string | Buffer): boolean {
  const bufA = typeof a === 'string' ? Buffer.from(a, 'utf8') : a;
  const bufB = typeof b === 'string' ? Buffer.from(b, 'utf8') : b;
  if (bufA.byteLength !== bufB.byteLength) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a Standard Webhooks signature header (webhook-id, webhook-timestamp, webhook-signature)
 * used by Dodo Payments and other Standard Webhooks providers.
 */
export function verifyStandardWebhookSignature(
  rawBody: Buffer,
  headers: {
    webhookId?: string | undefined;
    webhookTimestamp?: string | undefined;
    webhookSignature?: string | undefined;
  },
  secret: string,
  toleranceSeconds = 300,
): boolean {
  const { webhookId, webhookTimestamp, webhookSignature } = headers;
  if (!webhookId || !webhookTimestamp || !webhookSignature || !secret) {
    return false;
  }

  const tsNum = Number(webhookTimestamp.trim());
  if (!Number.isFinite(tsNum) || !Number.isInteger(tsNum)) {
    return false;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > toleranceSeconds) {
    return false;
  }

  const keyBytes = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice(6), 'base64')
    : Buffer.from(secret, 'utf8');
  if (keyBytes.byteLength === 0) {
    return false;
  }

  const signedPayload = `${webhookId}.${webhookTimestamp}.${rawBody.toString('utf8')}`;
  const expectedSig = createHmac('sha256', keyBytes).update(signedPayload).digest('base64');

  const candidates = webhookSignature.trim().split(/\s+/);
  for (const entry of candidates) {
    const commaIdx = entry.indexOf(',');
    if (commaIdx <= 0) continue;
    const version = entry.slice(0, commaIdx);
    const sig = entry.slice(commaIdx + 1);
    if (version !== 'v1' || !sig) continue;
    if (constantTimeEqual(sig, expectedSig)) {
      return true;
    }
  }
  return false;
}
