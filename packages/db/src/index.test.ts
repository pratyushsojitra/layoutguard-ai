import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { withTenant, withUser } from './index.js';

function createMockPool() {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  let released = false;

  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      calls.push(params ? { sql, params } : { sql });
      return { rows: [], rowCount: 0 };
    }),
    release: vi.fn(() => {
      released = true;
    }),
  } as unknown as PoolClient;

  return {
    pool: { connect: vi.fn(async () => client) },
    calls,
    isReleased: () => released,
  };
}

describe('withTenant', () => {
  it('sets transaction-local user_id and workspace_id and commits', async () => {
    const mock = createMockPool();
    const out = await withTenant(mock.pool, 'user-1', 'ws-1', async () => 42);

    expect(out).toBe(42);
    expect(mock.calls[0]?.sql).toBe('BEGIN');
    expect(mock.calls[1]?.sql).toContain("set_config('app.user_id', $1, true)");
    expect(mock.calls[1]?.params).toEqual(['user-1', 'ws-1']);
    expect(mock.calls[2]?.sql).toBe('COMMIT');
    expect(mock.isReleased()).toBe(true);
  });

  it('rolls back and releases client when work throws', async () => {
    const mock = createMockPool();
    await expect(
      withTenant(mock.pool, 'user-1', 'ws-1', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(mock.calls.map((c) => c.sql)).toContain('ROLLBACK');
    expect(mock.isReleased()).toBe(true);
  });

  it('rejects empty tenant identifiers', async () => {
    const mock = createMockPool();
    await expect(withTenant(mock.pool, '', 'ws-1', async () => 1)).rejects.toThrow();
    await expect(withUser(mock.pool, '', async () => 1)).rejects.toThrow();
  });
});
