import { createHmac, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { loadEnv } from '../../packages/config/src/index.js';
import { createApp } from '../../apps/api/src/app.js';
import { LocalArtifactStore } from '../../packages/browser/src/index.js';
import { sha256Buffer } from '../../packages/security/src/index.js';
import { processCheckJob } from '../../apps/worker/src/processor.js';
import { CircuitBreaker } from '../../apps/worker/src/notifier.js';
import { runRetentionJob } from '../../apps/worker/src/retention.js';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcBuf), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makeSolidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const off = y * rowSize;
    raw[off] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[off + 1 + x * 3] = rgb[0];
      raw[off + 2 + x * 3] = rgb[1];
      raw[off + 3 + x * 3] = rgb[2];
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

describe('Hardening 0018 Real-DB Integration Suite (ra_worker & ra_dashboard)', () => {
  let ctx: IntegrationContext;
  let artifacts: LocalArtifactStore;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    artifacts = new LocalArtifactStore(join(tmpdir(), `lg-it-0018-${Date.now()}`));
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  async function createTestServer() {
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
      RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_secret_123456',
    });
    const app = createApp({
      env,
      dashboardPool: ctx.apiPool,
      publicAuditPool: ctx.publicAuditPool,
      mailer: { send: async () => undefined },
      artifacts,
    });
    const server = app.listen(0);
    const port = (server.address() as { port: number }).port;
    return { app, server, base: `http://127.0.0.1:${port}`, env };
  }

  async function signupAndLogin(base: string, email: string) {
    const password = 'StrongPassword123!';
    const signupRes = await fetch(`${base}/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, displayName: 'Owner' }),
    });
    expect(signupRes.status).toBe(202);

    await ctx.adminPool.query(`UPDATE app.users SET email_verified_at = now() WHERE email = $1`, [email]);

    const loginRes = await fetch(`${base}/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';

    const meRes = await fetch(`${base}/v1/auth/me`, {
      headers: { cookie },
    });
    const meJson = (await meRes.json()) as {
      data: { user: { id: string }; csrfToken: string };
    };
    return {
      userId: meJson.data.user.id,
      cookie,
      csrfToken: meJson.data.csrfToken,
    };
  }

  it('1. ra_worker executes baseline creation, AI quota refund on failure, incident auto-resolve audit_logs, and retention cleanup', async () => {
    const user = await ctx.seedUser();
    const ws = await ctx.seedWorkspace({ ownerId: user.id, plan: 'solo', monthlyAiLimit: 500 });
    const proj = await ctx.seedProject(ws.id);
    const page = await ctx.seedPage(ws.id, proj.id, user.id, { url: 'https://example.com/' });

    const png1 = makeSolidPng(20, 20, [10, 20, 30]);
    const png2 = makeSolidPng(20, 20, [240, 20, 30]);
    let currentPng = png1;
    let currentDomHash = 'dom-v1';

    const mockRunner = {
      capturePage: async () => [
        {
          viewport: 'desktop' as const,
          pngBuffer: currentPng,
          domHash: currentDomHash,
          browserVersion: '130.0',
          consoleErrors: [],
          networkFailures: [],
          newConsoleErrors: [],
          criticalNetworkFailures: [],
          layoutIssues: [],
          loadTimeMs: 250,
          missingCriticalSelectors: [],
          responseTooLarge: false,
        },
        {
          viewport: 'mobile' as const,
          pngBuffer: currentPng,
          domHash: currentDomHash,
          browserVersion: '130.0',
          consoleErrors: [],
          networkFailures: [],
          newConsoleErrors: [],
          criticalNetworkFailures: [],
          layoutIssues: [],
          loadTimeMs: 240,
          missingCriticalSelectors: [],
          responseTooLarge: false,
        },
      ],
    };

    const run1Id = randomUUID();
    await ctx.adminPool.query(
      `INSERT INTO app.check_runs (id, workspace_id, page_id, status, trigger_source)
       VALUES ($1, $2, $3, 'queued', 'manual')`,
      [run1Id, ws.id, page.id],
    );

    // 1a. Baseline creation
    await processCheckJob(
      {
        id: 1,
        workspace_id: ws.id,
        kind: 'check',
        payload: { runId: run1Id, pageId: page.id, isBaseline: true, approvedBy: user.id },
        attempts: 1,
        max_attempts: 3,
      },
      {
        pool: ctx.workerPool,
        runner: mockRunner as never,
        artifacts,
        vision: { analyze: async () => ({ findings: [], promptTokens: 0, completionTokens: 0, model: 'mock' }) } as never,
        circuitBreaker: new CircuitBreaker(),
      },
    );

    const bCount = await ctx.adminPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM app.baselines WHERE page_id = $1`,
      [page.id],
    );
    expect(Number(bCount.rows[0]?.cnt)).toBe(2);

    // 1b. Check run with Vision AI failure -> refunds monthly_ai_used & global budget
    currentPng = png2;
    currentDomHash = 'dom-v2';
    const run2Id = randomUUID();
    await ctx.adminPool.query(
      `INSERT INTO app.check_runs (id, workspace_id, page_id, status, trigger_source)
       VALUES ($1, $2, $3, 'queued', 'manual')`,
      [run2Id, ws.id, page.id],
    );

    await processCheckJob(
      {
        id: 2,
        workspace_id: ws.id,
        kind: 'check',
        payload: { runId: run2Id, pageId: page.id, isBaseline: false },
        attempts: 1,
        max_attempts: 3,
      },
      {
        pool: ctx.workerPool,
        runner: mockRunner as never,
        artifacts,
        vision: {
          analyze: async () => {
            throw new Error('vision_500');
          },
        } as never,
        circuitBreaker: new CircuitBreaker(),
        globalDailyAiBudget: 100,
      },
    );

    const wsAfterFail = await ctx.adminPool.query<{ monthly_ai_used: number }>(
      `SELECT monthly_ai_used FROM app.workspaces WHERE id = $1`,
      [ws.id],
    );
    expect(wsAfterFail.rows[0]?.monthly_ai_used).toBe(0);

    // 1c. Auto-resolve open incident after 2 consecutive passes + audit_logs
    await ctx.adminPool.query(
      `INSERT INTO app.incidents (workspace_id, page_id, first_run_id, latest_run_id, status, severity, title, summary, fingerprint)
       VALUES ($1, $2, $3, $3, 'open', 'high', 'Visual shift', 'Shifted', 'fp-auto-1')`,
      [ws.id, page.id, run2Id],
    );
    currentPng = png1;
    currentDomHash = 'dom-v1';

    for (let i = 0; i < 2; i += 1) {
      const passRunId = randomUUID();
      await ctx.adminPool.query(
        `INSERT INTO app.check_runs (id, workspace_id, page_id, status, trigger_source)
         VALUES ($1, $2, $3, 'queued', 'manual')`,
        [passRunId, ws.id, page.id],
      );
      await processCheckJob(
        {
          id: 10 + i,
          workspace_id: ws.id,
          kind: 'check',
          payload: { runId: passRunId, pageId: page.id, isBaseline: false },
          attempts: 1,
          max_attempts: 3,
        },
        {
          pool: ctx.workerPool,
          runner: mockRunner as never,
          artifacts,
          vision: { analyze: async () => ({ findings: [], promptTokens: 0, completionTokens: 0, model: 'mock' }) } as never,
          circuitBreaker: new CircuitBreaker(),
        },
      );
    }

    const incAfter = await ctx.adminPool.query<{ status: string }>(
      `SELECT status FROM app.incidents WHERE fingerprint = 'fp-auto-1'`,
    );
    expect(incAfter.rows[0]?.status).toBe('auto_resolved');

    const auditAfter = await ctx.adminPool.query<{ action: string }>(
      `SELECT action FROM app.audit_logs WHERE workspace_id = $1 AND action = 'incident.auto_resolved'`,
      [ws.id],
    );
    expect(auditAfter.rowCount).toBe(1);

    // 1d. Retention cleanup (rate_limit_buckets, artifacts, baselines) under ra_worker
    await ctx.adminPool.query(
      `INSERT INTO app.rate_limit_buckets (key, tokens, last_refill_ms, expires_at)
       VALUES ('expired-rl', 1, 0, now() - interval '1 hour')`,
    );
    await runRetentionJob(ctx.workerPool, artifacts);
    const rlLeft = await ctx.adminPool.query(
      `SELECT key FROM app.rate_limit_buckets WHERE key = 'expired-rl'`,
    );
    expect(rlLeft.rowCount).toBe(0);
  });

  it('2 & 3 & 4 & 5 & 6. Reports, /metrics, Razorpay webhooks, quotas/masks, and public audit preview', async () => {
    const { server, base, env } = await createTestServer();
    try {
      const auth = await signupAndLogin(base, 'owner0018@example.com');
      const wsRes = await fetch(`${base}/v1/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
        body: JSON.stringify({ name: 'Hardening WS', slug: `hw-${Date.now()}`, timezone: 'UTC' }),
      });
      expect(wsRes.status).toBe(201);
      const wsId = ((await wsRes.json()) as { data: { id: string } }).data.id;

      const projRes = await fetch(`${base}/v1/workspaces/${wsId}/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
        body: JSON.stringify({ name: 'Prod Site', siteOrigin: 'https://example.com' }),
      });
      expect(projRes.status).toBe(201);
      const projId = ((await projRes.json()) as { data: { id: string } }).data.id;

      // Seed 1 page with mask_selectors, check_run, incident, queued job, pending notification
      const page = await ctx.seedPage(wsId, projId, auth.userId, { url: 'https://example.com/a' });
      await ctx.adminPool.query(
        `UPDATE app.monitored_pages SET mask_selectors = '["#cookie-banner"]'::jsonb WHERE id = $1`,
        [page.id],
      );
      const runId = randomUUID();
      await ctx.adminPool.query(
        `INSERT INTO app.check_runs (id, workspace_id, page_id, status, trigger_source)
         VALUES ($1, $2, $3, 'regression', 'manual')`,
        [runId, wsId, page.id],
      );
      const incId = randomUUID();
      await ctx.adminPool.query(
        `INSERT INTO app.incidents (id, workspace_id, page_id, first_run_id, latest_run_id, status, severity, title, summary, fingerprint)
         VALUES ($1, $2, $3, $4, $4, 'auto_resolved', 'high', 'Header shift', 'Fixed', 'fp-rep-1')`,
        [incId, wsId, page.id, runId],
      );
      await ctx.adminPool.query(
        `INSERT INTO app.jobs (workspace_id, kind, payload, status) VALUES ($1, 'check', '{}'::jsonb, 'queued')`,
        [wsId],
      );

      // Item 2: POST /reports works with opened_at + fixed/auto_resolved
      const repRes = await fetch(`${base}/v1/workspaces/${wsId}/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrfToken,
        },
        body: JSON.stringify({ projectId: projId, days: 30 }),
      });
      expect(repRes.status).toBe(201);
      const repJson = (await repRes.json()) as {
        data: { snapshot: { resolvedIncidents: number } };
      };
      expect(repJson.data.snapshot.resolvedIncidents).toBe(1);

      // Item 3: /metrics returns accurate non-zero queue depth via app.get_system_metrics()
      const metricsRes = await fetch(`${base}/metrics`, {
        headers: { authorization: `Bearer ${env.METRICS_TOKEN}` },
      });
      expect(metricsRes.status).toBe(200);
      const metricsText = await metricsRes.text();
      expect(metricsText).toContain('layoutguard_queue_depth 1');

      // Item 4: Razorpay webhooks under ra_dashboard
      await ctx.adminPool.query(
        `INSERT INTO app.billing_subscriptions (workspace_id, razorpay_subscription_id, plan, status)
         VALUES ($1, 'sub_0018_test', 'solo', 'created')`,
        [wsId],
      );
      const sendRzpWebhook = async (evtId: string, bodyObj: unknown) => {
        const raw = JSON.stringify(bodyObj);
        const sig = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET!).update(raw).digest('hex');
        return fetch(`${base}/v1/webhooks/razorpay`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-razorpay-signature': sig,
            'x-razorpay-event-id': evtId,
          },
          body: raw,
        });
      };

      const actRes = await sendRzpWebhook('evt-sub-act', {
        event: 'subscription.activated',
        payload: {
          subscription: {
            entity: {
              id: 'sub_0018_test',
              current_start: Math.floor(Date.now() / 1000),
              current_end: Math.floor(Date.now() / 1000) + 86400 * 30,
            },
          },
        },
      });
      expect(actRes.status).toBe(200);
      const wsPlanAfterAct = await ctx.adminPool.query<{ plan: string }>(
        `SELECT plan FROM app.workspaces WHERE id = $1`,
        [wsId],
      );
      expect(wsPlanAfterAct.rows[0]?.plan).toBe('solo');

      const cancelRes = await sendRzpWebhook('evt-sub-can', {
        event: 'subscription.cancelled',
        payload: { subscription: { entity: { id: 'sub_0018_test' } } },
      });
      expect(cancelRes.status).toBe(200);

      const failRes = await sendRzpWebhook('evt-sub-fail', {
        event: 'payment.failed',
        payload: { subscription: { entity: { id: 'sub_0018_test' } } },
      });
      expect(failRes.status).toBe(200);

      await ctx.adminPool.query(
        `INSERT INTO app.billing_orders (workspace_id, razorpay_order_id, razorpay_payment_id, plan, amount_paise, currency, status, paid_at, created_by)
         VALUES ($1, 'ord_ref_1', 'pay_ref_1', 'solo', 249900, 'INR', 'paid', now(), $2)`,
        [wsId, auth.userId],
      );
      const refundRes = await sendRzpWebhook('evt-ref-1', {
        event: 'refund.created',
        payload: { refund: { entity: { payment_id: 'pay_ref_1', amount: 249900 } } },
      });
      expect(refundRes.status).toBe(200);
      const wsPlanAfterRefund = await ctx.adminPool.query<{ plan: string }>(
        `SELECT plan FROM app.workspaces WHERE id = $1`,
        [wsId],
      );
      expect(wsPlanAfterRefund.rows[0]?.plan).toBe('starter');

      // Item 5: GET /pages preserves mask_selectors; import-sitemap enforces starter maxPages=3
      const pagesListRes = await fetch(`${base}/v1/workspaces/${wsId}/pages`, {
        headers: { cookie: auth.cookie },
      });
      const pagesListJson = (await pagesListRes.json()) as {
        data: Array<{ id: string; mask_selectors: string[] }>;
      };
      expect(pagesListJson.data[0]?.mask_selectors).toEqual(['#cookie-banner']);

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (u === 'https://example.com/sitemap.xml') {
          return new Response(
            `<?xml version="1.0"?><urlset>${[1, 2, 3, 4, 5]
              .map((n) => `<url><loc>https://example.com/p${n}</loc></url>`)
              .join('')}</urlset>`,
            { status: 200, headers: { 'Content-Type': 'application/xml' } },
          );
        }
        return origFetch(input, init);
      }) as typeof fetch;

      try {
        const smImpRes = await origFetch(`${base}/v1/workspaces/${wsId}/projects/${projId}/pages/import-sitemap`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://localhost:3000',
            cookie: auth.cookie,
            'x-csrf-token': auth.csrfToken,
          },
          body: JSON.stringify({ sitemapUrl: 'https://example.com/sitemap.xml', authorizedTarget: true }),
        });
        expect(smImpRes.status).toBe(202);
        const smImpJson = (await smImpRes.json()) as { data: { imported: number } };
        // Already had 1 page, starter maxPages=3 -> only 2 more allowed
        expect(smImpJson.data.imported).toBe(2);

        // Next import-sitemap returns 402
        const smBlockedRes = await origFetch(`${base}/v1/workspaces/${wsId}/projects/${projId}/pages/import-sitemap`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://localhost:3000',
            cookie: auth.cookie,
            'x-csrf-token': auth.csrfToken,
          },
          body: JSON.stringify({ sitemapUrl: 'https://example.com/sitemap.xml', authorizedTarget: true }),
        });
        expect(smBlockedRes.status).toBe(402);
      } finally {
        globalThis.fetch = origFetch;
      }

      // Item 6: Public audit preview returns valid JPEG bytes
      const rawAuditTok = 'pub-tok-0018-test';
      const auditId = randomUUID();
      const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const previewKey = `public-audits/${auditId}/desktop.jpg`;
      await artifacts.putObject(previewKey, jpgBytes, 'image/jpeg');
      await ctx.adminPool.query(
        `INSERT INTO public_audit.audits (id, token_hash, target_url, status, summary, expires_at)
         VALUES ($1, $2, 'https://example.com', 'completed', $3::jsonb, now() + interval '1 day')`,
        [auditId, sha256Buffer(rawAuditTok), JSON.stringify({ previews: { desktop: previewKey } })],
      );

      const previewRes = await fetch(`${base}/v1/public-audits/${rawAuditTok}/preview/desktop`);
      expect(previewRes.status).toBe(200);
      expect(previewRes.headers.get('content-type')).toContain('image/jpeg');
      const bodyBuf = Buffer.from(await previewRes.arrayBuffer());
      expect(bodyBuf.equals(jpgBytes)).toBe(true);
    } finally {
      server.close();
    }
  });
});
