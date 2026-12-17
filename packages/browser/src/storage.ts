import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

export interface ArtifactStore {
  putObject(key: string, data: Buffer, contentType: string): Promise<void>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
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
}
