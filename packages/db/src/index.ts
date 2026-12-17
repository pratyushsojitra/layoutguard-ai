import pg, { type Pool, type PoolClient, type PoolConfig } from 'pg';

export type DbPool = Pool;
export type DbClient = PoolClient;

export function createRolePool(connectionString: string, max = 10): Pool {
  const config: PoolConfig = {
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  };
  return new pg.Pool(config);
}

/**
 * Executes `work` inside a database transaction with transaction-local tenant context.
 * `set_config(..., true)` ensures pooled connections never leak `app.user_id` or `app.workspace_id`
 * across requests.
 */
export async function withTenant<T>(
  pool: Pick<Pool, 'connect'>,
  userId: string,
  workspaceId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!userId || !workspaceId) {
    throw new Error('withTenant requires both userId and workspaceId');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)",
      [userId, workspaceId],
    );
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Executes `work` inside a transaction with only `app.user_id` set (for /v1/me and /v1/workspaces).
 */
export async function withUser<T>(
  pool: Pick<Pool, 'connect'>,
  userId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!userId) {
    throw new Error('withUser requires userId');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
