import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { LocalArtifactStore } from '@layoutguard/browser';
import { loadEnv } from '@layoutguard/config';
import { hmacSha256Base64Url } from '@layoutguard/security';
import { createApp } from './app.js';
import { getPlanLimits } from './lib/plans.js';
import { verifyHmacHex } from './routes/billing.js';

const testEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL_API: 'postgresql://ra_dashboard:pw@localhost:5432/layoutguard',
  DATABASE_URL_WORKER: 'postgresql://ra_worker:pw@localhost:5432/layoutguard',
  DATABASE_URL_MIGRATOR: 'postgresql://ra_migrator:pw@localhost:5432/layoutguard',
  APP_ORIGIN: 'http://localhost:5173',
  API_ORIGIN: 'http://localhost:3001',
  SESSION_HASH_PEPPER: 'p'.repeat(32),
  CHANNEL_ENCRYPTION_KEY_V1: Buffer.alloc(32, 3).toString('base64'),
  EMAIL_PROVIDER: 'console',
});

function createFakePools() {
  const rawToken = 'valid-session-token-1234567890';
  const expectedCsrf = hmacSha256Base64Url(testEnv.SESSION_HASH_PEPPER, rawToken);

  const query = vi.fn(async (sql: string) => {
    if (sql.includes('app.rate_limit_buckets')) {
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('app.auth_lookup_session')) {
      return {
        rows: [
          {
            session_id: 'sess-1',
            user_id: 'user-1',
            csrf_secret: Buffer.alloc(32, 1),
            email: 'owner@example.com',
            display_name: 'Owner',
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.includes('app.get_public_report')) {
      return {
        rows: [
          {
            project_name: '<script>alert(1)</script>',
            workspace_name: 'Agency & Co',
            snapshot: { days: 30, totalRuns: 10, regressions: 1, generatedAt: '2026-12-15T00:00:00Z' },
          },
        ],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 0 };
  });

  const pool = {
    query,
    connect: vi.fn(async () => ({ query, release: vi.fn() })),
  } as unknown as Pool;

  return { pool, rawToken, expectedCsrf };
}

describe('API security & contract tests', () => {
  it('sets security headers on /healthz and blocks unauthenticated workspace access', async () => {
    const { pool } = createFakePools();
    const app = createApp({
      env: testEnv,
      dashboardPool: pool,
      publicAuditPool: pool,
      mailer: { send: vi.fn(async () => {}) },
      artifacts: new LocalArtifactStore('./.data/test-artifacts'),
    });

    const health = await request(app).get('/healthz');
    expect(health.status).toBe(200);
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['referrer-policy']).toBe('no-referrer');
    expect(health.headers['content-security-policy']).toContain("frame-ancestors 'none'");

    const unauth = await request(app).get('/v1/workspaces/ws-1/projects');
    expect(unauth.status).toBe(401);
  });

  it('enforces Origin and CSRF token on state-changing requests', async () => {
    const { pool, rawToken, expectedCsrf } = createFakePools();
    const app = createApp({
      env: testEnv,
      dashboardPool: pool,
      publicAuditPool: pool,
      mailer: { send: vi.fn(async () => {}) },
      artifacts: new LocalArtifactStore('./.data/test-artifacts'),
    });

    // Missing Origin -> 403
    const badOrigin = await request(app)
      .post('/v1/workspaces')
      .set('Cookie', `${testEnv.SESSION_COOKIE_NAME}=${rawToken}`)
      .set('X-CSRF-Token', expectedCsrf)
      .send({ name: 'My WS', slug: 'my-ws' });
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.body.error.code).toBe('origin_mismatch');

    // Wrong CSRF -> 403
    const badCsrf = await request(app)
      .post('/v1/workspaces')
      .set('Cookie', `${testEnv.SESSION_COOKIE_NAME}=${rawToken}`)
      .set('Origin', testEnv.APP_ORIGIN)
      .set('X-CSRF-Token', 'wrong-csrf')
      .send({ name: 'My WS', slug: 'my-ws' });
    expect(badCsrf.status).toBe(403);
    expect(badCsrf.body.error.code).toBe('csrf_invalid');
  });

  it('escapes HTML and sets noindex/no-store on public reports', async () => {
    const { pool } = createFakePools();
    const app = createApp({
      env: testEnv,
      dashboardPool: pool,
      publicAuditPool: pool,
      mailer: { send: vi.fn(async () => {}) },
      artifacts: new LocalArtifactStore('./.data/test-artifacts'),
    });

    const res = await request(app).get('/r/some-share-token');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(res.text).not.toContain('<script>alert(1)</script>');
  });

  it('rejects unknown fields in strict Zod request schemas', async () => {
    const { pool } = createFakePools();
    const app = createApp({
      env: testEnv,
      dashboardPool: pool,
      publicAuditPool: pool,
      mailer: { send: vi.fn(async () => {}) },
      artifacts: new LocalArtifactStore('./.data/test-artifacts'),
    });

    const res = await request(app).post('/v1/auth/signup').send({
      email: 'new@example.com',
      password: 'strongpassword123',
      displayName: 'New User',
      isAdmin: true,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it('rejects non-UUID route params with 400 and hides internal SSRF details on bad URLs', async () => {
    const { pool, rawToken, expectedCsrf } = createFakePools();
    const app = createApp({
      env: testEnv,
      dashboardPool: pool,
      publicAuditPool: pool,
      mailer: { send: vi.fn(async () => {}) },
      artifacts: new LocalArtifactStore('./.data/test-artifacts'),
    });

    const badUuid = await request(app)
      .get('/v1/workspaces/not-a-uuid/projects')
      .set('Cookie', `${testEnv.SESSION_COOKIE_NAME}=${rawToken}`);
    expect(badUuid.status).toBe(400);
    expect(badUuid.body.error.code).toBe('invalid_identifier');

    const ssrfUrl = await request(app)
      .post('/v1/workspaces/11111111-1111-1111-1111-111111111111/projects')
      .set('Cookie', `${testEnv.SESSION_COOKIE_NAME}=${rawToken}`)
      .set('Origin', testEnv.APP_ORIGIN)
      .set('X-CSRF-Token', expectedCsrf)
      .send({ name: 'Test', siteOrigin: 'https://169.254.169.254' });
    expect(ssrfUrl.status).toBe(400);
    expect(ssrfUrl.body.error.code).toBe('invalid_target_url');
    expect(ssrfUrl.body.error.message).not.toContain('169.254');

    const badSitemap = await request(app)
      .post('/v1/workspaces/11111111-1111-1111-1111-111111111111/projects/22222222-2222-2222-2222-222222222222/pages/import-sitemap')
      .set('Cookie', `${testEnv.SESSION_COOKIE_NAME}=${rawToken}`)
      .set('Origin', testEnv.APP_ORIGIN)
      .set('X-CSRF-Token', expectedCsrf)
      .send({ sitemapUrl: 'https://127.0.0.1/sitemap.xml', authorizedTarget: true });
    expect(badSitemap.status).toBe(404); // project lookup returns null in fake pool
  });

  it('verifies Razorpay HMAC signatures and resolves plan quotas', async () => {
    const { createHmac } = await import('node:crypto');
    const secret = 'rzp_test_secret_12345';
    const payload = 'order_123|pay_456';
    const sig = createHmac('sha256', secret).update(payload).digest('hex');

    expect(verifyHmacHex(payload, secret, sig)).toBe(true);
    expect(verifyHmacHex(payload, secret, '0'.repeat(64))).toBe(false);

    expect(getPlanLimits('starter').maxPages).toBe(3);
    expect(getPlanLimits('agency').maxPages).toBe(50);
    expect(getPlanLimits('unknown').key).toBe('starter');
  });
});
