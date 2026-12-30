import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { ArtifactStore } from '@layoutguard/browser';
import type { AppEnv } from '@layoutguard/config';
import { withTenant } from '@layoutguard/db';
import { encryptJson, randomToken, sha256Buffer, validateTargetUrl } from '@layoutguard/security';
import { escapeHtml } from '../lib/mailer.js';
import {
  postgresRateLimitMiddleware,
  PostgresTokenBucketLimiter,
} from '../lib/rateLimit.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateUuidParams } from '../middleware/security.js';

const createWebhookSchema = z
  .object({
    projectId: z.string().uuid(),
    name: z.string().trim().min(1).max(120),
  })
  .strict();

const createChannelSchema = z
  .object({
    kind: z.enum(['email', 'slack_webhook']),
    name: z.string().trim().min(1).max(120),
    email: z.string().email().optional(),
    webhookUrl: z.string().url().optional(),
    digestEnabled: z.boolean().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.kind === 'email' && !val.email) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'email is required for email channel' });
    }
    if (val.kind === 'slack_webhook' && !val.webhookUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'webhookUrl is required for slack_webhook channel',
      });
    }
  });

const createReportSchema = z
  .object({
    projectId: z.string().uuid(),
    days: z.number().int().min(1).max(90).default(30),
  })
  .strict();

const publicAuditSchema = z
  .object({
    url: z.string().url().max(2048),
  })
  .strict();

export function createChannelsReportsRouter(
  dashboardPool: Pool,
  publicAuditPool: Pool,
  env: AppEnv,
  artifacts?: ArtifactStore,
): Router {
  const router = Router();
  const reportLimiter = new PostgresTokenBucketLimiter(dashboardPool, 60, 1);
  const publicAuditIpLimiter = new PostgresTokenBucketLimiter(dashboardPool, 3, 1 / 1200);
  const publicAuditDomainLimiter = new PostgresTokenBucketLimiter(dashboardPool, 2, 1 / 1800);
  const webhookLimiter = new PostgresTokenBucketLimiter(dashboardPool, 30, 0.5);

  // ---- Workspace Channels, Reports, Usage, Audit Logs ----
  router.get('/v1/workspaces/:wid/channels', requireAuth(dashboardPool, env), validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const rows = await withTenant(dashboardPool, auth.userId, wid, async (client) => {
      // Column-level SELECT: never reads config_ciphertext or secret_ciphertext
      const r = await client.query(
        'SELECT id, workspace_id, kind, name, enabled, digest_enabled, created_at FROM app.channels WHERE workspace_id = $1 ORDER BY created_at DESC',
        [wid],
      );
      return r.rows;
    });
    res.json({ data: rows, requestId: req.id });
  });

  router.post(
    '/v1/workspaces/:wid/channels',
    requireAuth(dashboardPool, env),
    validateUuidParams('wid'),
    validateBody(createChannelSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const body = req.body as {
        kind: 'email' | 'slack_webhook';
        name: string;
        email?: string;
        webhookUrl?: string;
        digestEnabled?: boolean;
      };

      if (body.kind === 'slack_webhook' && body.webhookUrl) {
        const parsed = new URL(body.webhookUrl);
        if (parsed.hostname !== 'hooks.slack.com') {
          res.status(400).json({
            error: {
              code: 'invalid_slack_host',
              message: 'Slack webhook must target hooks.slack.com',
              requestId: req.id,
            },
          });
          return;
        }
        await validateTargetUrl(body.webhookUrl);
      }

      const configPayload =
        body.kind === 'email' ? { email: body.email } : { webhookUrl: body.webhookUrl };
      const enc = encryptJson(
        configPayload,
        env.CHANNEL_ENCRYPTION_KEY_V1,
        `jobwatch:channel-config:v1:${wid}`,
        1,
      );

      const created = await withTenant(dashboardPool, auth.userId, wid, async (client) => {
        const r = await client.query(
          `INSERT INTO app.channels
             (workspace_id, kind, name, config_ciphertext, config_nonce, config_key_version, digest_enabled)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, workspace_id, kind, name, enabled, digest_enabled, created_at`,
          [wid, body.kind, body.name, enc.ciphertext, enc.nonce, enc.keyVersion, body.digestEnabled ?? false],
        );
        await client.query(
          `INSERT INTO app.audit_logs (workspace_id, actor_user_id, action, resource_type, resource_id)
           VALUES ($1, $2, 'channel.created', 'channel', $3)`,
          [wid, auth.userId, r.rows[0]?.id ?? null],
        );
        return r.rows[0] ?? null;
      });

      res.status(201).json({ data: created, requestId: req.id });
    },
  );

  router.delete('/v1/workspaces/:wid/channels/:id', requireAuth(dashboardPool, env), validateUuidParams('wid', 'id'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const id = req.params.id ?? '';
    const auth = req.auth!;
    const deleted = await withTenant(dashboardPool, auth.userId, wid, async (client) => {
      const r = await client.query('DELETE FROM app.channels WHERE id = $1 RETURNING id', [id]);
      return (r.rowCount ?? 0) > 0;
    });
    if (!deleted) {
      res.status(404).json({ error: { code: 'not_found', message: 'Channel not found', requestId: req.id } });
      return;
    }
    res.json({ data: { deleted: true }, requestId: req.id });
  });

  router.post(
    '/v1/workspaces/:wid/reports',
    requireAuth(dashboardPool, env),
    validateUuidParams('wid'),
    validateBody(createReportSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const { projectId, days } = req.body as { projectId: string; days: number };

      const rawToken = randomToken(32);
      const tokenHash = sha256Buffer(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000);

      const created = await withTenant(dashboardPool, auth.userId, wid, async (client) => {
        const stats = await client.query<{
          total_runs: string;
          regressions: string;
          pages_monitored: string;
        }>(
          `SELECT count(*)::text AS total_runs,
                  count(*) FILTER (WHERE r.status = 'regression')::text AS regressions,
                  count(DISTINCT p.id)::text AS pages_monitored
           FROM app.monitored_pages p
           LEFT JOIN app.check_runs r
             ON r.workspace_id = p.workspace_id
            AND r.page_id = p.id
            AND r.created_at >= now() - make_interval(days => $2)
           WHERE p.project_id = $1`,
          [projectId, days],
        );
        const incStats = await client.query<{ resolved_count: string }>(
          `SELECT count(*) FILTER (WHERE i.status IN ('fixed', 'baseline_approved', 'auto_resolved'))::text AS resolved_count
           FROM app.incidents i
           JOIN app.monitored_pages p ON p.workspace_id = i.workspace_id AND p.id = i.page_id
           WHERE p.project_id = $1 AND i.opened_at >= now() - make_interval(days => $2)`,
          [projectId, days],
        );
        const recentInc = await client.query<{
          title: string;
          severity: string;
          status: string;
          opened_at: string;
        }>(
          `SELECT i.title, i.severity, i.status, i.opened_at
           FROM app.incidents i
           JOIN app.monitored_pages p ON p.workspace_id = i.workspace_id AND p.id = i.page_id
           WHERE p.project_id = $1 AND i.opened_at >= now() - make_interval(days => $2)
           ORDER BY i.opened_at DESC
           LIMIT 5`,
          [projectId, days],
        );
        const snapshot = {
          days,
          totalRuns: Number(stats.rows[0]?.total_runs ?? '0'),
          regressions: Number(stats.rows[0]?.regressions ?? '0'),
          pagesMonitored: Number(stats.rows[0]?.pages_monitored ?? '0'),
          resolvedIncidents: Number(incStats.rows[0]?.resolved_count ?? '0'),
          recentIncidents: recentInc.rows.map((row) => ({
            title: row.title,
            severity: row.severity,
            status: row.status,
            createdAt: row.opened_at,
          })),
          generatedAt: new Date().toISOString(),
        };

        const ins = await client.query<{ id: string }>(
          `INSERT INTO app.reports (workspace_id, project_id, token_hash, snapshot, expires_at, created_by)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6)
           RETURNING id`,
          [wid, projectId, tokenHash, JSON.stringify(snapshot), expiresAt, auth.userId],
        );
        return { reportId: ins.rows[0]?.id, shareToken: rawToken, snapshot };
      });

      res.status(201).json({ data: created, requestId: req.id });
    },
  );

  router.get('/v1/workspaces/:wid/usage', requireAuth(dashboardPool, env), validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const rows = await withTenant(dashboardPool, auth.userId, wid, async (client) => {
      const r = await client.query(
        'SELECT day, checks_total, regressions, ai_calls, bytes_stored FROM app.daily_stats WHERE workspace_id = $1 ORDER BY day DESC LIMIT 30',
        [wid],
      );
      return r.rows;
    });
    res.json({ data: rows, requestId: req.id });
  });

  router.get('/v1/workspaces/:wid/audit-logs', requireAuth(dashboardPool, env), validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const rows = await withTenant(dashboardPool, auth.userId, wid, async (client) => {
      const r = await client.query(
        'SELECT id, actor_user_id, action, resource_type, resource_id, metadata, created_at FROM app.audit_logs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100',
        [wid],
      );
      return r.rows;
    });
    res.json({ data: rows, requestId: req.id });
  });

  // ---- Webhooks (Deploy / CI Triggers) ----
  router.get('/v1/workspaces/:wid/webhooks', requireAuth(dashboardPool, env), validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const rows = await withTenant(dashboardPool, auth.userId, wid, async (client) => {
      const r = await client.query(
        'SELECT id, project_id, name, enabled, created_at FROM app.webhook_triggers WHERE workspace_id = $1 ORDER BY created_at DESC',
        [wid],
      );
      return r.rows;
    });
    res.json({ data: rows, requestId: req.id });
  });

  router.post(
    '/v1/workspaces/:wid/webhooks',
    requireAuth(dashboardPool, env),
    validateUuidParams('wid'),
    validateBody(createWebhookSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const { projectId, name } = req.body as { projectId: string; name: string };
      const rawToken = randomToken(32);
      const tokenHash = sha256Buffer(rawToken);

      const created = await withTenant(dashboardPool, auth.userId, wid, async (client) => {
        const r = await client.query<{ id: string }>(
          `INSERT INTO app.webhook_triggers (workspace_id, project_id, name, token_hash)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [wid, projectId, name, tokenHash],
        );
        return {
          id: r.rows[0]?.id,
          name,
          projectId,
          triggerUrl: `${env.API_ORIGIN}/hooks/trigger/${rawToken}`,
        };
      });
      res.status(201).json({ data: created, requestId: req.id });
    },
  );

  router.delete(
    '/v1/workspaces/:wid/webhooks/:id',
    requireAuth(dashboardPool, env),
    validateUuidParams('wid', 'id'),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const id = req.params.id ?? '';
      const auth = req.auth!;
      const deleted = await withTenant(dashboardPool, auth.userId, wid, async (client) => {
        const r = await client.query('DELETE FROM app.webhook_triggers WHERE id = $1 RETURNING id', [id]);
        return (r.rowCount ?? 0) > 0;
      });
      if (!deleted) {
        res.status(404).json({ error: { code: 'not_found', message: 'Webhook not found', requestId: req.id } });
        return;
      }
      res.json({ data: { deleted: true }, requestId: req.id });
    },
  );

  // ---- Public Redacted White-Label HTML Report ----
  router.get(
    '/r/:shareToken',
    postgresRateLimitMiddleware(reportLimiter, (req) => `report:${req.ip ?? 'unknown'}`, { failClosed: false }),
    async (req, res) => {
      const shareToken = req.params.shareToken ?? '';
      const result = await dashboardPool.query<{
        project_name: string;
        workspace_name: string;
        snapshot: {
          days: number;
          totalRuns: number;
          regressions: number;
          pagesMonitored?: number;
          resolvedIncidents?: number;
          recentIncidents?: Array<{ title: string; severity: string; status: string; createdAt: string }>;
          generatedAt: string;
        };
      }>(
        'SELECT project_name, workspace_name, snapshot FROM app.get_public_report($1)',
        [sha256Buffer(shareToken)],
      );

      const report = result.rows[0];
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (!report) {
        res.status(404).send('<h1>Report not found or expired</h1>');
        return;
      }

      const total = Number(report.snapshot.totalRuns);
      const regressions = Number(report.snapshot.regressions);
      const pagesMonitored = Number(report.snapshot.pagesMonitored ?? 0);
      const resolvedIncidents = Number(report.snapshot.resolvedIncidents ?? 0);
      const recentIncidents = report.snapshot.recentIncidents ?? [];
      const passRate = total > 0 ? Math.max(0, Math.round(((total - regressions) / total) * 1000) / 10) : 100;
      const incidentRowsHtml =
        recentIncidents.length === 0
          ? '<div style="padding:12px 14px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;color:#166534;font-size:13.5px">Zero visual or runtime regressions detected in this monitoring window.</div>'
          : `<table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="text-align:left;color:#71717a;border-bottom:1px solid #e4e4e7"><th style="padding:8px 6px">Incident</th><th style="padding:8px 6px">Severity</th><th style="padding:8px 6px">Status</th><th style="padding:8px 6px">Detected</th></tr></thead><tbody>${recentIncidents
              .map(
                (inc) =>
                  `<tr style="border-bottom:1px solid #f4f4f5"><td style="padding:8px 6px">${escapeHtml(inc.title)}</td><td style="padding:8px 6px;text-transform:uppercase;font-weight:600">${escapeHtml(inc.severity)}</td><td style="padding:8px 6px">${escapeHtml(inc.status)}</td><td style="padding:8px 6px;color:#71717a">${escapeHtml(new Date(inc.createdAt).toLocaleDateString())}</td></tr>`,
              )
              .join('')}</tbody></table>`;

      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(report.project_name)} — Visual QA Reliability Report</title>
  <style>
    body{font-family:Inter,system-ui,sans-serif;background:#fafafa;color:#09090b;margin:0;padding:32px 16px}
    .sheet{max-width:820px;margin:0 auto;background:#fff;border:1px solid #e4e4e7;border-radius:14px;padding:32px;box-shadow:0 8px 24px -12px rgba(0,0,0,.08)}
    .hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1px solid #e4e4e7;padding-bottom:18px;margin-bottom:24px}
    .badge{background:#dcfce7;color:#15803d;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700}
    .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:24px}
    .kpi{background:#fafafa;border:1px solid #e4e4e7;border-radius:10px;padding:14px}
    .kpi small{color:#71717a;font-size:12px;display:block}
    .kpi strong{font-size:24px;letter-spacing:-.02em}
    .foot{border-top:1px solid #e4e4e7;padding-top:16px;margin-top:24px;color:#71717a;font-size:12px}
    @media print{body{background:#fff;padding:0}.sheet{border:none;box-shadow:none}}
  </style>
</head>
<body>
  <article class="sheet">
    <div class="hdr">
      <div>
        <div style="font-size:12px;color:#4f46e5;font-weight:700;text-transform:uppercase;letter-spacing:.05em">${escapeHtml(report.workspace_name)}</div>
        <h1 style="margin:6px 0 4px;font-size:24px">${escapeHtml(report.project_name)} — Visual QA Report</h1>
        <div style="color:#71717a;font-size:13px">Monitoring Window: Last ${Number(report.snapshot.days)} days • Generated ${escapeHtml(new Date(report.snapshot.generatedAt).toUTCString())}</div>
      </div>
      <span class="badge">${passRate}% Visual Health</span>
    </div>
    <div class="kpis">
      <div class="kpi"><small>Total Checks Run</small><strong>${total}</strong></div>
      <div class="kpi"><small>Regressions Caught</small><strong style="color:${regressions > 0 ? '#b91c1c' : '#15803d'}">${regressions}</strong></div>
      <div class="kpi"><small>Issues Resolved</small><strong style="color:#15803d">${resolvedIncidents}</strong></div>
      <div class="kpi"><small>Pages Protected</small><strong>${pagesMonitored}</strong></div>
    </div>
    <h2 style="font-size:15px;margin:0 0 10px">Recent Caught &amp; Protected Events</h2>
    ${incidentRowsHtml}
    <p style="font-size:13.5px;color:#52525b;line-height:1.6;margin-top:18px">
      Every monitored check renders the live site in an isolated Chromium browser across Desktop (1440×900) and Mobile (390×844) viewports, verifying DOM structure, console errors, critical assets, and semantic layout integrity.
    </p>
    <div class="foot">
      Tip: Press Ctrl+P (or Cmd+P) to save this report as a clean PDF for client delivery.
    </div>
  </article>
</body>
</html>`;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    },
  );

  // ---- Webhook Trigger (enqueues checks for bound project) ----
  router.post(
    '/hooks/trigger/:token',
    postgresRateLimitMiddleware(webhookLimiter, (req) => `hook:${req.ip ?? 'unknown'}`, { failClosed: true }),
    async (req, res) => {
      const token = req.params.token ?? '';
      const resolved = await dashboardPool.query<{
        trigger_id: string;
        queued_count: number;
      }>('SELECT trigger_id, queued_count FROM app.enqueue_webhook_trigger($1)', [
        sha256Buffer(token),
      ]);
      const match = resolved.rows[0];
      if (!match) {
        res.status(404).json({ error: { code: 'not_found', message: 'Trigger not found', requestId: req.id } });
        return;
      }
      res.status(202).json({
        data: { accepted: true, triggerId: match.trigger_id, queued: match.queued_count },
        requestId: req.id,
      });
    },
  );

  // ---- Isolated Public Instant Audit (per-IP AND per-domain Postgres-backed rate limits) ----
  router.post(
    '/v1/public-audits',
    postgresRateLimitMiddleware(publicAuditIpLimiter, (req) => `pubaudit:ip:${req.ip ?? 'unknown'}`),
    validateBody(publicAuditSchema),
    async (req, res) => {
      const { url } = req.body as { url: string };
      const validated = await validateTargetUrl(url, { allowHttp: false, allowIpLiterals: false });
      const domainOk = await publicAuditDomainLimiter
        .consume(`pubaudit:host:${validated.url.hostname.toLowerCase()}`)
        .catch(() => true);
      if (!domainOk) {
        res.status(429).json({
          error: {
            code: 'rate_limited',
            message: 'This domain was audited recently. Please try again later.',
            requestId: req.id,
          },
        });
        return;
      }

      const rawToken = randomToken(32);
      const tokenHash = sha256Buffer(rawToken);
      const expiresAt = new Date(Date.now() + 24 * 3600 * 1000);

      await publicAuditPool.query(
        `INSERT INTO public_audit.audits (token_hash, target_url, expires_at)
         VALUES ($1, $2, $3)`,
        [tokenHash, url, expiresAt],
      );

      res.status(202).json({
        data: { auditToken: rawToken, status: 'queued' },
        requestId: req.id,
      });
    },
  );

  router.get('/v1/public-audits/:token', async (req, res) => {
    const token = req.params.token ?? '';
    const r = await publicAuditPool.query(
      'SELECT status, summary, failure_code, expires_at, created_at FROM public_audit.audits WHERE token_hash = $1 AND expires_at > now()',
      [sha256Buffer(token)],
    );
    const row = r.rows[0];
    if (!row) {
      res.status(404).json({ error: { code: 'not_found', message: 'Audit not found', requestId: req.id } });
      return;
    }
    res.json({ data: row, requestId: req.id });
  });

  router.get('/v1/public-audits/:token/preview/:viewport', async (req, res) => {
    const token = req.params.token ?? '';
    const viewport = req.params.viewport;
    if (viewport !== 'desktop' && viewport !== 'mobile') {
      res.status(400).json({ error: { code: 'invalid_viewport', message: 'Viewport must be desktop or mobile', requestId: req.id } });
      return;
    }
    if (!artifacts) {
      res.status(404).json({ error: { code: 'not_found', message: 'Preview store unavailable', requestId: req.id } });
      return;
    }

    const r = await publicAuditPool.query<{
      id: string;
      status: string;
      summary: { previews?: { desktop?: string; mobile?: string } } | null;
    }>(
      'SELECT id, status, summary FROM public_audit.audits WHERE token_hash = $1 AND expires_at > now()',
      [sha256Buffer(token)],
    );
    const row = r.rows[0];
    if (!row || row.status !== 'completed') {
      res.status(404).json({ error: { code: 'not_found', message: 'Audit preview not found', requestId: req.id } });
      return;
    }
    const expectedPrefix = `public-audits/${row.id}/`;
    const candidateKey = row.summary?.previews?.[viewport];
    const key =
      candidateKey && candidateKey.startsWith(expectedPrefix)
        ? candidateKey
        : `public-audits/${row.id}/${viewport}.jpg`;
    let buf: Buffer | null = null;
    try {
      buf = await artifacts.getObject(key);
    } catch {
      buf = null;
    }
    if (!buf) {
      res.status(404).json({ error: { code: 'not_found', message: 'Preview image not found', requestId: req.id } });
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  });

  return router;
}
