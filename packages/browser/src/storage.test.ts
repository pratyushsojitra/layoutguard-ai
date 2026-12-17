import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalArtifactStore } from './storage.js';

describe('LocalArtifactStore', () => {
  it('stores, reads, deletes objects and blocks path traversal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lg-artifacts-'));
    try {
      const store = new LocalArtifactStore(dir);
      await store.putObject('ws1/run1/desktop.png', Buffer.from('png-bytes'), 'image/png');
      const got = await store.getObject('ws1/run1/desktop.png');
      expect(got.toString('utf8')).toBe('png-bytes');

      await expect(store.putObject('../escape.txt', Buffer.from('x'), 'text/plain')).rejects.toThrow();
      await store.deleteObject('ws1/run1/desktop.png');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
