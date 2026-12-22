import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';

export interface ArtifactStore {
  putObject(key: string, data: Buffer, contentType: string): Promise<void>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  listObjects?(prefix: string): Promise<Array<{ key: string; lastModifiedMs: number }>>;
}

/**
 * Bounded local filesystem ArtifactStore for development and single-VPS MVP.
 * Prevents path traversal by validating normalized paths stay within baseDir.
 */
export class LocalArtifactStore implements ArtifactStore {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = resolve(baseDir);
  }

  private resolveSafePath(key: string): string {
    const cleaned = key.replace(/^\/+/, '');
    if (!cleaned || cleaned.includes('..')) {
      throw new Error('invalid_artifact_key');
    }
    const full = resolve(this.baseDir, cleaned);
    if (!full.startsWith(this.baseDir + sep)) {
      throw new Error('artifact_path_traversal_blocked');
    }
    return full;
  }

  async putObject(key: string, data: Buffer, _contentType: string): Promise<void> {
    const full = this.resolveSafePath(key);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, data);
  }

  async getObject(key: string): Promise<Buffer> {
    const full = this.resolveSafePath(key);
    return readFile(full);
  }

  async deleteObject(key: string): Promise<void> {
    const full = this.resolveSafePath(key);
    await rm(full, { force: true });
  }

  async listObjects(prefix: string): Promise<Array<{ key: string; lastModifiedMs: number }>> {
    const cleaned = prefix.replace(/^\/+/, '').replace(/\/+$/, '');
    const root = cleaned ? this.resolveSafePath(cleaned) : this.baseDir;
    const out: Array<{ key: string; lastModifiedMs: number }> = [];
    const walk = async (dir: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const full = resolve(dir, e.name);
        if (e.isDirectory()) {
          await walk(full);
        } else if (e.isFile()) {
          const st = await stat(full);
          out.push({
            key: relative(this.baseDir, full).replace(/\\/g, '/'),
            lastModifiedMs: st.mtimeMs,
          });
        }
      }
    };
    await walk(root);
    return out;
  }
}

import { createHash, createHmac } from 'node:crypto';

export interface R2Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function encodeS3Key(key: string): string {
  return key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

export class R2ArtifactStore implements ArtifactStore {
  private readonly endpoint: string;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly region: string;

  constructor(cfg: R2Config) {
    this.endpoint = cfg.endpoint.replace(/\/+$/, '');
    this.bucket = cfg.bucket;
    this.accessKeyId = cfg.accessKeyId;
    this.secretAccessKey = cfg.secretAccessKey;
    this.region = cfg.region ?? 'auto';
  }

  private signingKey(dateStamp: string): Buffer {
    const kDate = hmacSha256(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.region);
    const kService = hmacSha256(kRegion, 's3');
    return hmacSha256(kService, 'aws4_request');
  }

  private buildHeaders(
    method: string,
    key: string,
    payloadHash: string,
    extraHeaders: Record<string, string> = {},
  ): Record<string, string> {
    const url = new URL(`${this.endpoint}/${encodeURIComponent(this.bucket)}/${encodeS3Key(key)}`);
    const { amzDate, dateStamp } = formatAmzDate(new Date());
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      ...extraHeaders,
    };

    const sortedKeys = Object.keys(headers)
      .map((k) => k.toLowerCase())
      .sort();
    const canonicalHeaders = sortedKeys
      .map((k) => {
        const origKey = Object.keys(headers).find((h) => h.toLowerCase() === k)!;
        return `${k}:${headers[origKey]!.trim()}\n`;
      })
      .join('');
    const signedHeaders = sortedKeys.join(';');
    const canonicalRequest = [
      method,
      url.pathname,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');
    const signature = createHmac('sha256', this.signingKey(dateStamp))
      .update(stringToSign)
      .digest('hex');

    headers['Authorization'] =
      `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return headers;
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    const url = `${this.endpoint}/${encodeURIComponent(this.bucket)}/${encodeS3Key(key)}`;
    const headers = this.buildHeaders('PUT', key, sha256Hex(body), {
      'content-type': contentType,
    });
    const res = await fetch(url, { method: 'PUT', headers, body: new Uint8Array(body) });
    if (!res.ok) {
      throw new Error(`r2_put_failed_${res.status}`);
    }
  }

  async getObject(key: string): Promise<Buffer> {
    const url = `${this.endpoint}/${encodeURIComponent(this.bucket)}/${encodeS3Key(key)}`;
    const headers = this.buildHeaders('GET', key, sha256Hex(''));
    const res = await fetch(url, { method: 'GET', headers });
    if (!res.ok) {
      throw new Error(`r2_get_failed_${res.status}`);
    }
    const ab = await res.arrayBuffer();
    return Buffer.from(ab);
  }

  async deleteObject(key: string): Promise<void> {
    const url = `${this.endpoint}/${encodeURIComponent(this.bucket)}/${encodeS3Key(key)}`;
    const headers = this.buildHeaders('DELETE', key, sha256Hex(''));
    const res = await fetch(url, { method: 'DELETE', headers });
    if (!res.ok && res.status !== 404) {
      throw new Error(`r2_delete_failed_${res.status}`);
    }
  }

  getSignedUrl(key: string, expiresSeconds = 900): string {
    const url = new URL(`${this.endpoint}/${encodeURIComponent(this.bucket)}/${encodeS3Key(key)}`);
    const { amzDate, dateStamp } = formatAmzDate(new Date());
    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const query = new URLSearchParams({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.accessKeyId}/${credentialScope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(expiresSeconds),
      'X-Amz-SignedHeaders': 'host',
    });
    const sortedQuery = [...query.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    const canonicalRequest = [
      'GET',
      url.pathname,
      sortedQuery,
      `host:${url.host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');
    const signature = createHmac('sha256', this.signingKey(dateStamp))
      .update(stringToSign)
      .digest('hex');
    return `${url.origin}${url.pathname}?${sortedQuery}&X-Amz-Signature=${signature}`;
  }
}

export interface ArtifactStoreEnv {
  ARTIFACT_STORE?: 'local' | 'r2' | string | undefined;
  ARTIFACT_LOCAL_DIR: string;
  R2_ENDPOINT?: string | undefined;
  R2_BUCKET?: string | undefined;
  R2_ACCESS_KEY_ID?: string | undefined;
  R2_SECRET_ACCESS_KEY?: string | undefined;
}

export function createArtifactStore(env: ArtifactStoreEnv): ArtifactStore {
  if (env.ARTIFACT_STORE === 'r2') {
    if (!env.R2_ENDPOINT || !env.R2_BUCKET || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) {
      throw new Error('missing_r2_configuration');
    }
    return new R2ArtifactStore({
      endpoint: env.R2_ENDPOINT,
      bucket: env.R2_BUCKET,
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    });
  }
  return new LocalArtifactStore(env.ARTIFACT_LOCAL_DIR);
}
