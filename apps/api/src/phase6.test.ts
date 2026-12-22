import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from './app.js';
import { PostgresTokenBucketLimiter } from './lib/rateLimit.js';

describe('Phase 6: trust proxy, Postgres rate limiter, /healthz, /metrics', () => {
  it('exposes /healthz and Prometheus /metrics with queue depth and oldest job age', async () => {
    const mockPool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('app.get_system_metrics')) {
          return {
            rows: [
              {
                queue_depth: '4',
                oldest_age_sec: 12,
                dead_letter_total: '0',
                pending_notifications: '0',
                ai_calls_today: 17,
                sum_ms: '3500',
                run_count: '10',
                le_1000: '8',
                le_5000: '10',
                le_15000: '10',
                le_60000: '10',
              },
            ],
          };
        }
        return { rows: [{ '?column?': 1 }] };
      }),
    };

    const env = {
      NODE_ENV: 'test',
      PORT_API: 4000,
      LOG_LEVEL: 'silent',
      APP_ORIGIN: 'http://localhost:5173',
      DATABASE_URL_API: 'postgres://localhost/test',
      DATABASE_URL_WORKER: 'postgres://localhost/test',
      SESSION_HASH_PEPPER: 'a'.repeat(44),
      CHANNEL_ENCRYPTION_KEY_V1: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      EMAIL_PROVIDER: 'console',
      SMTP_HOST: 'localhost',
      SMTP_PORT: 1025,
      EMAIL_FROM: 'alerts@layoutguard.local',
      ARTIFACT_STORE: 'local',
      ARTIFACT_LOCAL_DIR: './tmp',
      VISION_PROVIDER: 'mock',
      VISION_MODEL: 'gemini-2.5-flash',
      AI_GLOBAL_DAILY_BUDGET_CALLS: 200,
      ARGON2_MEMORY_KIB: 19456,
      ARGON2_TIME_COST: 2,
      ARGON2_PARALLELISM: 1,
      WORKER_CONCURRENCY: 1,
      WORKER_MAX_RSS_MB: 1536,
      TRUSTED_PROXY_HOPS: 1,
    };

    const app = createApp({
      env: env as never,
      dashboardPool: mockPool as never,
      publicAuditPool: mockPool as never,
      mailer: { send: vi.fn() } as never,
      artifacts: {} as never,
    });

    expect(app.get('trust proxy')).toBe(1);

    const hz = await request(app).get('/healthz');
    expect(hz.status).toBe(200);
    expect(hz.body.ok).toBe(true);

    const metrics = await request(app).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('layoutguard_queue_depth 4');
    expect(metrics.text).toContain('layoutguard_oldest_queued_job_age_seconds 12');
    expect(metrics.text).toContain('layoutguard_ai_calls_today 17');
  });

  it('PostgresTokenBucketLimiter executes atomic upsert query', async () => {
    const queries: string[] = [];
    const mockPool = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        return { rows: [{ allowed: true }], rowCount: 1 };
      }),
    };
    const limiter = new PostgresTokenBucketLimiter(mockPool as never, 5, 1);
    const allowed = await limiter.consume('pubaudit:ip:1.2.3.4');
    expect(allowed).toBe(true);
    expect(queries.some((q) => q.includes('INSERT INTO app.rate_limit_buckets'))).toBe(true);
  });
});
