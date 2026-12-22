import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { R2ArtifactStore, createArtifactStore } from './storage.js';

describe('Phase 1: R2ArtifactStore & shared factory', () => {
  let server: http.Server;
  let port: number;
  const objects = new Map<string, { body: Buffer; contentType: string }>();

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const key = decodeURIComponent(url.pathname.slice(1));
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.method === 'PUT') {
          objects.set(key, {
            body: Buffer.concat(chunks),
            contentType: String(req.headers['content-type'] ?? 'application/octet-stream'),
          });
          res.writeHead(200);
          res.end();
        } else if (req.method === 'GET') {
          const item = objects.get(key);
          if (!item) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': item.contentType });
          res.end(item.body);
        } else if (req.method === 'DELETE') {
          objects.delete(key);
          res.writeHead(204);
          res.end();
        } else {
          res.writeHead(405);
          res.end();
        }
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('puts, gets, deletes, and signs URLs via R2ArtifactStore', async () => {
    const store = new R2ArtifactStore({
      endpoint: `http://127.0.0.1:${port}`,
      bucket: 'test-bucket',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
    });

    await store.putObject('ws-1/run-1/desktop.png', Buffer.from('hello-r2'), 'image/png');
    const fetched = await store.getObject('ws-1/run-1/desktop.png');
    expect(fetched.toString('utf8')).toBe('hello-r2');

    const signed = store.getSignedUrl('ws-1/run-1/desktop.png', 300);
    expect(signed).toContain('X-Amz-Signature=');
    expect(signed).toContain('X-Amz-Expires=300');

    await store.deleteObject('ws-1/run-1/desktop.png');
    await expect(store.getObject('ws-1/run-1/desktop.png')).rejects.toThrow('r2_get_failed_404');
  });

  it('createArtifactStore honors ARTIFACT_STORE=r2 and ARTIFACT_STORE=local', () => {
    const local = createArtifactStore({
      ARTIFACT_STORE: 'local',
      ARTIFACT_LOCAL_DIR: './tmp-artifacts',
    });
    expect(local.constructor.name).toBe('LocalArtifactStore');

    const r2 = createArtifactStore({
      ARTIFACT_STORE: 'r2',
      ARTIFACT_LOCAL_DIR: './tmp-artifacts',
      R2_ENDPOINT: `http://127.0.0.1:${port}`,
      R2_BUCKET: 'test-bucket',
      R2_ACCESS_KEY_ID: 'ak',
      R2_SECRET_ACCESS_KEY: 'sk',
    });
    expect(r2).toBeInstanceOf(R2ArtifactStore);
  });
});
