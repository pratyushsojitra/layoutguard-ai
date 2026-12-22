import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

describe('No Docker leftovers policy', () => {
  it('has no docker-compose files or docker compose references in docs/README', () => {
    const root = resolve(import.meta.dirname, '../../..');
    expect(existsSync(resolve(root, 'docker-compose.yml'))).toBe(false);
    expect(existsSync(resolve(root, 'docker-compose.prod.yml'))).toBe(false);
    expect(existsSync(resolve(root, 'infra/docker'))).toBe(false);

    const readme = readFileSync(resolve(root, 'README.md'), 'utf8');
    expect(readme).not.toMatch(/docker[- ]compose/i);
  });
});
