import type { Request, Response, NextFunction } from 'express';
import type { Pool } from 'pg';

/**
 * Postgres-backed distributed token bucket limiter with atomic row-locked updates.
 */
export class PostgresTokenBucketLimiter {
  constructor(
    private readonly pool: Pool,
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    private readonly ttlSeconds = 3600,
  ) {}

  async consume(key: string): Promise<boolean> {
    const nowMs = Date.now();
    await this.pool.query(
      `INSERT INTO app.rate_limit_buckets (key, tokens, last_refill_ms, expires_at)
       VALUES ($1, $2::double precision, $3::bigint, now() + ($4::text || ' seconds')::interval)
       ON CONFLICT (key) DO NOTHING`,
      [key, this.capacity, nowMs, String(this.ttlSeconds)],
    );

    const upd = await this.pool.query(
      `UPDATE app.rate_limit_buckets
       SET tokens = LEAST(
             $2::double precision,
             tokens + GREATEST(0, ($3::bigint - last_refill_ms) / 1000.0) * $5::double precision
           ) - 1.0,
           last_refill_ms = $3::bigint,
           expires_at = now() + ($4::text || ' seconds')::interval
       WHERE key = $1
         AND LEAST(
           $2::double precision,
           tokens + GREATEST(0, ($3::bigint - last_refill_ms) / 1000.0) * $5::double precision
         ) >= 1.0`,
      [key, this.capacity, nowMs, String(this.ttlSeconds), this.refillPerSecond],
    );

    return (upd.rowCount ?? 0) > 0;
  }
}

export function postgresRateLimitMiddleware(
  limiter: PostgresTokenBucketLimiter,
  keyFn: (req: Request) => string | string[],
  opts: { failClosed?: boolean } = {},
) {
  const failClosed = opts.failClosed ?? true;
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const rawKeys = keyFn(req);
    const keys = Array.isArray(rawKeys) ? rawKeys : [rawKeys];
    try {
      for (const key of keys) {
        const ok = await limiter.consume(key);
        if (!ok) {
          res.status(429).json({
            error: {
              code: 'rate_limited',
              message: 'Too many requests, please try again later.',
              requestId: req.id ?? 'unknown',
            },
          });
          return;
        }
      }
      next();
    } catch {
      if (failClosed) {
        res.status(503).json({
          error: {
            code: 'rate_limiter_unavailable',
            message: 'Rate limit service temporarily unavailable.',
            requestId: req.id ?? 'unknown',
          },
        });
        return;
      }
      next();
    }
  };
}

export async function cleanupExpiredRateLimitBuckets(pool: Pool): Promise<number> {
  const res = await pool.query('DELETE FROM app.rate_limit_buckets WHERE expires_at < now()');
  return res.rowCount ?? 0;
}
