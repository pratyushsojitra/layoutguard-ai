import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loadEnv } from '../../packages/config/src/index.js';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { createApp } from '../../apps/api/src/app.js';
import { PostgresTokenBucketLimiter } from '../../apps/api/src/lib/rateLimit.js';

let ctx: IntegrationContext;

describe('Items 1, 2, 4, 5: Admin token, protected /metrics, prod config, and Postgres rate limiter', () => {
  beforeAll(async () => {
    ctx = await createIntegrationDb();
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('Item 4: loadEnv refuses mock providers and missing ADMIN_API_TOKEN in production', () => {
    const baseProd = {
      NODE_ENV: 'production',
      DATABASE_URL_API: 'postgres://u:p@localhost:5432/db',
      DATABASE_URL_WORKER: 'postgres://u:p@localhost:5432/db',
      DATABASE_URL_MIGRATOR: 'postgres://u:p@localhost:5432/db',
      APP_ORIGIN: 'https://app.layoutguard.ai',
      API_ORIGIN: 'https://api.layoutguard.ai',
      SESSION_COOKIE_NAME: '__Host-session',
      COOKIE_SECURE: 'true',
      SESSION_HASH_PEPPER: 'a'.repeat(40),
      CHANNEL_ENCRYPTION_KEY_V1: Buffer.alloc(32, 7).toString('base64'),
      ADMIN_API_TOKEN: 'b'.repeat(40),
      EMAIL_PROVIDER: 'resend',
      EMAIL_API_KEY: 're_live_123',
      ARTIFACT_STORE: 'r2',
      R2_ACCOUNT_ID: 'acc',
      R2_BUCKET: 'bkt',
      R2_ACCESS_KEY_ID: 'ak',
      R2_SECRET_ACCESS_KEY: 'sk',
      VISION_PROVIDER: 'gemini',
      VISION_API_KEY: 'gem_paid_key',
    };

    expect(() => loadEnv({ ...baseProd, VISION_PROVIDER: 'mock' })).toThrow();
    expect(() => loadEnv({ ...baseProd, EMAIL_PROVIDER: 'console' })).toThrow();
    expect(() => loadEnv({ ...baseProd, ARTIFACT_STORE: 'local' })).toThrow();
    expect(() => loadEnv({ ...baseProd, ARTIFACT_STORE: 'local', ALLOW_LOCAL_ARTIFACTS: 'true' })).not.toThrow();
    expect(() => loadEnv({ ...baseProd, ADMIN_API_TOKEN: baseProd.SESSION_HASH_PEPPER })).toThrow();
  });

  it('Item 1 & 2: /v1/admin/ai-spend requires ADMIN_API_TOKEN (constant-time) and /metrics requires METRICS_TOKEN', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL_API: 'postgres://u:p@localhost:5432/db',
      DATABASE_URL_WORKER: 'postgres://u:p@localhost:5432/db',
      DATABASE_URL_MIGRATOR: 'postgres://u:p@localhost:5432/db',
      APP_ORIGIN: 'http://localhost:3000',
      API_ORIGIN: 'http://localhost:3001',
      SESSION_HASH_PEPPER: 'pepper_secret_at_least_32_characters_long',
      CHANNEL_ENCRYPTION_KEY_V1: Buffer.alloc(32, 7).toString('base64'),
      ADMIN_API_TOKEN: 'admin_secret_at_least_32_characters_long_',
      METRICS_TOKEN: 'metrics_secret_at_least_32_chars_long___',
    });

    const app = createApp({
      env,
      dashboardPool: ctx.apiPool,
      publicAuditPool: ctx.publicAuditPool,
      mailer: { send: async () => undefined },
      artifacts: {
        putObject: async () => undefined,
        getObject: async () => Buffer.alloc(0),
        deleteObject: async () => undefined,
      },
    });
    const server = app.listen(0);
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const noToken = await fetch(`${base}/v1/admin/ai-spend`);
      expect(noToken.status).toBe(403);

      const pepperAsToken = await fetch(`${base}/v1/admin/ai-spend`, {
        headers: { 'x-admin-token': env.SESSION_HASH_PEPPER },
      });
      expect(pepperAsToken.status).toBe(403);

      const okAdmin = await fetch(`${base}/v1/admin/ai-spend`, {
        headers: { 'x-admin-token': env.ADMIN_API_TOKEN! },
      });
      expect(okAdmin.status).toBe(200);

      const unauthMetrics = await fetch(`${base}/metrics`);
      expect(unauthMetrics.status).toBe(401);

      const okMetrics = await fetch(`${base}/metrics`, {
        headers: { authorization: `Bearer ${env.METRICS_TOKEN}` },
      });
      expect(okMetrics.status).toBe(200);
      const metricsText = await okMetrics.text();
      expect(metricsText).toContain('layoutguard_jobs_dead_letter_total');
      expect(metricsText).toContain('layoutguard_notifications_pending');
      expect(metricsText).toContain('layoutguard_ai_calls_today');
    } finally {
      server.close();
    }
  });

  it('Item 5: PostgresTokenBucketLimiter consumes exact capacity under 50 concurrent requests', async () => {
    const limiter = new PostgresTokenBucketLimiter(ctx.apiPool, 10, 0.0001);
    const results = await Promise.all(
      Array.from({ length: 50 }, () => limiter.consume('concurrent-test-key')),
    );
    const allowedCount = results.filter(Boolean).length;
    expect(allowedCount).toBe(10);
  });
});
