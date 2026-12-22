import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AppEnv } from '@layoutguard/config';
import { createPageSchema, createProjectSchema } from '@layoutguard/contracts';
import { withTenant } from '@layoutguard/db';
import { encryptJson, validateTargetUrl } from '@layoutguard/security';
import { getPlanLimits, validateScheduleInterval } from '../lib/plans.js';
import { PostgresTokenBucketLimiter } from '../lib/rateLimit.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateUuidParams } from '../middleware/security.js';
import {
  bulkImportSitemapPages,
  createMonitoredPageWithBaselineJob,
  deleteMonitoredPage,
  deleteProject,
  enqueueAllProjectChecks,
  enqueueManualPageCheck,
  findMonitoredPageById,
  findProjectById,
  insertProject,
  listMonitoredPages,
  listProjects,
  updateProject,
} from '../repositories/projectsRepo.js';

const importSitemapSchema = z
  .object({
    sitemapUrl: z.string().url().max(2048),
    authorizedTarget: z.literal(true),
  })
  .strict();

const patchProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    archived: z.boolean().optional(),
    ignoreHosts: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
    authHeaders: z.record(z.string().max(256), z.string().max(2048)).optional(),
    authCookies: z
      .array(
        z
          .object({
            name: z.string().min(1).max(256),
            value: z.string().max(4096),
            path: z.string().max(256).optional(),
          })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict();

const patchPageSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    scheduleCron: z.string().trim().min(1).max(100).nullable().optional(),
    maskSelectors: z.array(z.string().trim().min(1).max(256)).max(20).optional(),
    criticalSelectors: z.array(z.string().trim().min(1).max(256)).max(20).optional(),
    waitForSelector: z.string().trim().min(1).max(256).nullable().optional(),
    waitMs: z.number().int().min(0).max(10000).nullable().optional(),
    thresholdPct: z.number().min(0).max(100).optional(),
  })
  .strict();

export function createProjectsPagesRouter(pool: Pool, env: AppEnv): Router {
  const router = Router();
  router.use(requireAuth(pool, env));

  router.post(
    '/:wid/projects',
    validateUuidParams('wid'),
    validateBody(createProjectSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const { name, siteOrigin } = req.body as { name: string; siteOrigin: string };

      await validateTargetUrl(siteOrigin, { allowHttp: env.NODE_ENV !== 'production' });

      const project = await withTenant(pool, auth.userId, wid, (client) =>
        insertProject(client, wid, name, new URL(siteOrigin).origin),
      );

      if (!project) {
        res.status(404).json({
          error: { code: 'not_found', message: 'Workspace not found', requestId: req.id },
        });
        return;
      }
      res.status(201).json({ data: project, requestId: req.id });
    },
  );

  router.get('/:wid/projects', validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const rows = await withTenant(pool, auth.userId, wid, (client) => listProjects(client, wid));
    res.json({ data: rows, requestId: req.id });
  });

  router.get('/:wid/projects/:pid', validateUuidParams('wid', 'pid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const pid = req.params.pid ?? '';
    const auth = req.auth!;

    const row = await withTenant(pool, auth.userId, wid, (client) => findProjectById(client, pid));
    if (!row) {
      res.status(404).json({ error: { code: 'not_found', message: 'Project not found', requestId: req.id } });
      return;
    }
    res.json({ data: row, requestId: req.id });
  });

  router.patch(
    '/:wid/projects/:pid',
    validateUuidParams('wid', 'pid'),
    validateBody(patchProjectSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const pid = req.params.pid ?? '';
      const auth = req.auth!;
      const { name, archived, ignoreHosts, authHeaders, authCookies } = req.body as {
        name?: string;
        archived?: boolean;
        ignoreHosts?: string[];
        authHeaders?: Record<string, string>;
        authCookies?: Array<{ name: string; value: string; path?: string }>;
      };

      const encryptedAuth =
        authHeaders !== undefined || authCookies !== undefined
          ? encryptJson(
              { headers: authHeaders ?? {}, cookies: authCookies ?? [] },
              env.CHANNEL_ENCRYPTION_KEY_V1,
              `${wid}:${pid}`,
              1,
            )
          : null;

      const row = await withTenant(pool, auth.userId, wid, (client) =>
        updateProject(client, pid, name ?? null, archived ?? null, ignoreHosts ?? null, encryptedAuth),
      );
      if (!row) {
        res.status(404).json({ error: { code: 'not_found', message: 'Project not found', requestId: req.id } });
        return;
      }
      res.json({ data: row, requestId: req.id });
    },
  );

  router.delete('/:wid/projects/:pid', validateUuidParams('wid', 'pid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const pid = req.params.pid ?? '';
    const auth = req.auth!;
    const deleted = await withTenant(pool, auth.userId, wid, (client) => deleteProject(client, pid));
    if (!deleted) {
      res.status(404).json({ error: { code: 'not_found', message: 'Project not found', requestId: req.id } });
      return;
    }
    res.json({ data: { deleted: true }, requestId: req.id });
  });

  router.post(
    '/:wid/projects/:pid/pages',
    validateUuidParams('wid', 'pid'),
    validateBody(createPageSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const pid = req.params.pid ?? '';
      const auth = req.auth!;
      const body = req.body as {
        url: string;
        label?: string;
        scheduleCron?: string;
        timezone: string;
        maskSelectors: string[];
        criticalSelectors: string[];
        thresholdPct: number;
      };

      const validated = await validateTargetUrl(body.url, { allowHttp: env.NODE_ENV !== 'production' });
      const normalizedUrl = validated.url.toString();

      const result = await withTenant(pool, auth.userId, wid, async (client) => {
        const quotaRes = await client.query<{ plan: string; page_count: number }>(
          `SELECT w.plan,
                  (SELECT count(*)::int FROM app.monitored_pages mp WHERE mp.workspace_id = w.id) AS page_count
           FROM app.workspaces w
           WHERE w.id = $1`,
          [wid],
        );
        const quota = quotaRes.rows[0];
        let nextRunAt: Date | null = null;
        if (quota) {
          const limits = getPlanLimits(quota.plan);
          if (quota.page_count >= limits.maxPages) {
            return { limitReached: true as const, maxPages: limits.maxPages, plan: limits.label };
          }
          if (body.scheduleCron) {
            const cronCheck = validateScheduleInterval(body.scheduleCron, limits.minCheckIntervalMinutes, body.timezone);
            if (!cronCheck.valid) {
              return { cronInvalid: true as const, message: cronCheck.error ?? 'Invalid schedule interval' };
            }
            nextRunAt = cronCheck.nextRunAt ?? null;
          }
        }
        const created = await createMonitoredPageWithBaselineJob(client, {
          workspaceId: wid,
          projectId: pid,
          url: body.url,
          normalizedUrl,
          label: body.label ?? null,
          scheduleCron: body.scheduleCron ?? null,
          nextRunAt,
          timezone: body.timezone,
          maskSelectors: body.maskSelectors,
          criticalSelectors: body.criticalSelectors,
          thresholdPct: body.thresholdPct,
          approvedBy: auth.userId,
        });
        return { limitReached: false as const, created };
      });

      if ('cronInvalid' in result && result.cronInvalid) {
        res.status(400).json({
          error: { code: 'invalid_schedule_interval', message: result.message, requestId: req.id },
        });
        return;
      }
      if ('limitReached' in result && result.limitReached) {
        res.status(402).json({
          error: {
            code: 'plan_limit_reached',
            message: `${result.plan} plan limit (${result.maxPages} pages) reached. Upgrade in Billing to add more pages.`,
            requestId: req.id,
          },
        });
        return;
      }

      if (!result.created) {
        res.status(404).json({ error: { code: 'not_found', message: 'Project not found', requestId: req.id } });
        return;
      }
      res.status(202).json({ data: result.created, requestId: req.id });
    },
  );

  router.get('/:wid/pages', validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const rows = await withTenant(pool, auth.userId, wid, (client) => listMonitoredPages(client, wid));
    res.json({ data: rows, requestId: req.id });
  });

  router.get('/:wid/pages/:pageId', validateUuidParams('wid', 'pageId'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const pageId = req.params.pageId ?? '';
    const auth = req.auth!;

    const row = await withTenant(pool, auth.userId, wid, (client) =>
      findMonitoredPageById(client, pageId),
    );
    if (!row) {
      res.status(404).json({ error: { code: 'not_found', message: 'Page not found', requestId: req.id } });
      return;
    }
    res.json({ data: row, requestId: req.id });
  });

  router.patch(
    '/:wid/pages/:pageId',
    validateUuidParams('wid', 'pageId'),
    validateBody(patchPageSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const pageId = req.params.pageId ?? '';
      const auth = req.auth!;
      const b = req.body as {
        label?: string;
        enabled?: boolean;
        scheduleCron?: string | null;
        maskSelectors?: string[];
        criticalSelectors?: string[];
        waitForSelector?: string | null;
        waitMs?: number | null;
        thresholdPct?: number;
      };

      const row = await withTenant(pool, auth.userId, wid, async (client) => {
        let nextRunAt: Date | null = null;
        if (b.scheduleCron) {
          const metaRes = await client.query<{ plan: string; timezone: string }>(
            `SELECT w.plan, COALESCE(p.timezone, w.timezone, 'UTC') AS timezone
             FROM app.workspaces w
             LEFT JOIN app.monitored_pages p ON p.id = $2
             WHERE w.id = $1`,
            [wid, pageId],
          );
          const limits = getPlanLimits(metaRes.rows[0]?.plan ?? 'starter');
          const tz = metaRes.rows[0]?.timezone ?? 'UTC';
          const cronCheck = validateScheduleInterval(b.scheduleCron, limits.minCheckIntervalMinutes, tz);
          if (!cronCheck.valid) {
            return { cronInvalid: true as const, message: cronCheck.error ?? 'Invalid schedule interval' };
          }
          nextRunAt = cronCheck.nextRunAt ?? null;
        }
        const r = await client.query(
          `UPDATE app.monitored_pages
           SET label = COALESCE($2, label),
               enabled = COALESCE($3, enabled),
               schedule_cron = CASE WHEN $4::boolean THEN $5 ELSE schedule_cron END,
               next_run_at = CASE WHEN $4::boolean THEN $6::timestamptz ELSE next_run_at END,
               mask_selectors = COALESCE($7::jsonb, mask_selectors),
               critical_selectors = COALESCE($8::jsonb, critical_selectors),
               wait_for_selector = CASE WHEN $9::boolean THEN $10 ELSE wait_for_selector END,
               wait_ms = CASE WHEN $11::boolean THEN $12 ELSE wait_ms END,
               threshold_pct = COALESCE($13, threshold_pct),
               config_version = config_version + 1
           WHERE id = $1
           RETURNING id, label, enabled, schedule_cron, next_run_at, mask_selectors, critical_selectors, wait_for_selector, wait_ms, threshold_pct, config_version`,
          [
            pageId,
            b.label ?? null,
            b.enabled ?? null,
            b.scheduleCron !== undefined,
            b.scheduleCron ?? null,
            nextRunAt ? nextRunAt.toISOString() : null,
            b.maskSelectors ? JSON.stringify(b.maskSelectors) : null,
            b.criticalSelectors ? JSON.stringify(b.criticalSelectors) : null,
            b.waitForSelector !== undefined,
            b.waitForSelector ?? null,
            b.waitMs !== undefined,
            b.waitMs ?? null,
            b.thresholdPct ?? null,
          ],
        );
        return r.rows[0] ?? null;
      });

      if (row && 'cronInvalid' in row && row.cronInvalid) {
        res.status(400).json({
          error: { code: 'invalid_schedule_interval', message: row.message, requestId: req.id },
        });
        return;
      }
      if (!row) {
        res.status(404).json({ error: { code: 'not_found', message: 'Page not found', requestId: req.id } });
        return;
      }
      res.json({ data: row, requestId: req.id });
    },
  );

  router.delete('/:wid/pages/:pageId', validateUuidParams('wid', 'pageId'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const pageId = req.params.pageId ?? '';
    const auth = req.auth!;
    const deleted = await withTenant(pool, auth.userId, wid, (client) => deleteMonitoredPage(client, pageId));
    if (!deleted) {
      res.status(404).json({ error: { code: 'not_found', message: 'Page not found', requestId: req.id } });
      return;
    }
    res.json({ data: { deleted: true }, requestId: req.id });
  });

  const manualRunLimiter = new PostgresTokenBucketLimiter(pool, 10, 1 / 6);

  router.post('/:wid/pages/:pageId/checks', validateUuidParams('wid', 'pageId'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const pageId = req.params.pageId ?? '';
    const auth = req.auth!;

    const allowed = await manualRunLimiter.consume(`manual:${wid}`).catch(() => false);
    if (!allowed) {
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many manual check requests. Please wait a moment.', requestId: req.id },
      });
      return;
    }

    const result = await withTenant(pool, auth.userId, wid, async (client) => {
      const q = await client.query<{ plan: string; manual_today: number; checks_month: number }>(
        `SELECT w.plan,
                (SELECT count(*)::int FROM app.check_runs r
                 WHERE r.workspace_id = w.id AND r.trigger_source = 'manual'
                   AND r.created_at >= date_trunc('day', now() AT TIME ZONE 'UTC')) AS manual_today,
                (SELECT count(*)::int FROM app.check_runs r
                 WHERE r.workspace_id = w.id
                   AND r.created_at >= date_trunc('month', now() AT TIME ZONE 'UTC')) AS checks_month
         FROM app.workspaces w
         WHERE w.id = $1`,
        [wid],
      );
      const row = q.rows[0];
      if (row) {
        const limits = getPlanLimits(row.plan);
        if (row.manual_today >= limits.maxManualRunsPerDay) {
          return { quotaError: `Daily manual run limit (${limits.maxManualRunsPerDay}) reached for ${limits.label}.` };
        }
        if (row.checks_month >= limits.maxChecksPerMonth) {
          return { quotaError: `Monthly check limit (${limits.maxChecksPerMonth}) reached for ${limits.label}.` };
        }
      }
      const enqueued = await enqueueManualPageCheck(client, wid, pageId);
      return { quotaError: null, enqueued };
    });

    if (result.quotaError) {
      res.status(429).json({ error: { code: 'plan_quota_exceeded', message: result.quotaError, requestId: req.id } });
      return;
    }

    if (!result.enqueued) {
      res.status(404).json({ error: { code: 'not_found', message: 'Enabled page not found', requestId: req.id } });
      return;
    }
    res.status(202).json({ data: result.enqueued, requestId: req.id });
  });

  // ---- Sitemap Bulk Import (SSRF-safe, bounded 256 KB, max 25 same-origin URLs) ----
  router.post(
    '/:wid/projects/:pid/pages/import-sitemap',
    validateUuidParams('wid', 'pid'),
    validateBody(importSitemapSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const pid = req.params.pid ?? '';
      const auth = req.auth!;
      const { sitemapUrl } = req.body as { sitemapUrl: string };

      const project = await withTenant(pool, auth.userId, wid, (client) => findProjectById(client, pid));
      if (!project) {
        res.status(404).json({ error: { code: 'not_found', message: 'Project not found', requestId: req.id } });
        return;
      }

      const validated = await validateTargetUrl(sitemapUrl, { allowHttp: env.NODE_ENV !== 'production' });
      if (validated.url.origin !== (project as { site_origin: string }).site_origin) {
        res.status(400).json({
          error: {
            code: 'origin_mismatch',
            message: 'Sitemap URL must match the project site origin.',
            requestId: req.id,
          },
        });
        return;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      let xmlText = '';
      try {
        const resp = await fetch(validated.url.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
        });
        if (!resp.ok) {
          res.status(400).json({
            error: { code: 'sitemap_fetch_failed', message: 'Unable to fetch sitemap.', requestId: req.id },
          });
          return;
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.byteLength > 256 * 1024) {
          res.status(400).json({
            error: { code: 'sitemap_too_large', message: 'Sitemap exceeds 256 KB limit.', requestId: req.id },
          });
          return;
        }
        xmlText = buf.toString('utf8');
      } finally {
        clearTimeout(timer);
      }

      // Extract <loc> tags without XML entity expansion (immune to XXE).
      const urls: string[] = [];
      const locRegex = /<loc>\s*(https?:\/\/[^<\s]+)\s*<\/loc>/gi;
      let match: RegExpExecArray | null;
      while ((match = locRegex.exec(xmlText)) !== null && urls.length < 25) {
        const raw = match[1];
        if (!raw) continue;
        try {
          const u = new URL(raw);
          if (u.origin === (project as { site_origin: string }).site_origin) {
            urls.push(u.toString());
          }
        } catch {
          // skip malformed loc entry
        }
      }

      if (urls.length === 0) {
        res.status(400).json({
          error: { code: 'sitemap_empty', message: 'No valid same-origin URLs found in sitemap.', requestId: req.id },
        });
        return;
      }

      const result = await withTenant(pool, auth.userId, wid, (client) =>
        bulkImportSitemapPages(client, wid, pid, urls, auth.userId),
      );
      if ('limitReached' in result && result.limitReached) {
        res.status(402).json({
          error: {
            code: 'plan_limit_reached',
            message: `${result.plan} plan limit (${result.maxPages} pages) reached. Upgrade in Billing to import more pages.`,
            requestId: req.id,
          },
        });
        return;
      }
      res.status(202).json({ data: result, requestId: req.id });
    },
  );

  // ---- Bulk Run All Project Pages ----
  router.post('/:wid/projects/:pid/run-all', validateUuidParams('wid', 'pid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const pid = req.params.pid ?? '';
    const auth = req.auth!;

    const allowed = await manualRunLimiter.consume(`manual:${wid}`).catch(() => false);
    if (!allowed) {
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many manual check requests. Please wait a moment.', requestId: req.id },
      });
      return;
    }

    const result = await withTenant(pool, auth.userId, wid, async (client) => {
      const enabledRes = await client.query<{ enabled_pages: number }>(
        'SELECT count(*)::int AS enabled_pages FROM app.monitored_pages WHERE project_id = $1 AND enabled = true',
        [pid],
      );
      const enabledPages = enabledRes.rows[0]?.enabled_pages ?? 0;
      if (enabledPages === 0) {
        return { quotaError: null, enqueued: { queued: 0 } };
      }

      const q = await client.query<{ plan: string; manual_today: number; checks_month: number }>(
        `SELECT w.plan,
                (SELECT count(*)::int FROM app.check_runs r
                 WHERE r.workspace_id = w.id AND r.trigger_source = 'manual'
                   AND r.created_at >= date_trunc('day', now() AT TIME ZONE 'UTC')) AS manual_today,
                (SELECT count(*)::int FROM app.check_runs r
                 WHERE r.workspace_id = w.id
                   AND r.created_at >= date_trunc('month', now() AT TIME ZONE 'UTC')) AS checks_month
         FROM app.workspaces w
         WHERE w.id = $1`,
        [wid],
      );
      const row = q.rows[0];
      if (row) {
        const limits = getPlanLimits(row.plan);
        if (row.manual_today + enabledPages > limits.maxManualRunsPerDay) {
          const remaining = Math.max(0, limits.maxManualRunsPerDay - row.manual_today);
          return {
            quotaError: `Daily manual run limit (${limits.maxManualRunsPerDay}) exceeded: ${remaining} remaining, ${enabledPages} pages requested for ${limits.label}.`,
          };
        }
        if (row.checks_month + enabledPages > limits.maxChecksPerMonth) {
          const remaining = Math.max(0, limits.maxChecksPerMonth - row.checks_month);
          return {
            quotaError: `Monthly check limit (${limits.maxChecksPerMonth}) exceeded: ${remaining} remaining, ${enabledPages} pages requested for ${limits.label}.`,
          };
        }
      }
      const enqueued = await enqueueAllProjectChecks(client, wid, pid);
      return { quotaError: null, enqueued };
    });

    if (result.quotaError) {
      res.status(429).json({ error: { code: 'plan_quota_exceeded', message: result.quotaError, requestId: req.id } });
      return;
    }
    res.status(202).json({ data: result.enqueued, requestId: req.id });
  });

  return router;
}
