import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRolePool } from './index.js';

async function runMigrations(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL_MIGRATOR;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL_MIGRATOR is required');
  }

  const migrationsDir = resolve(process.env.MIGRATIONS_DIR ?? 'database/migrations');
  const pool = createRolePool(databaseUrl, 2);

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app.schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql') && f !== '0000_roles.sql')
      .sort();

    const appliedRes = await pool.query<{ filename: string }>(
      'SELECT filename FROM app.schema_migrations',
    );
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO app.schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.log(`Applied migration: ${file}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

runMigrations().catch((err: unknown) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
