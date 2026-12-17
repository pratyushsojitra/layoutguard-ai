import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AppEnv } from '@layoutguard/config';
import { createPageSchema, createProjectSchema } from '@layoutguard/contracts';
import { withTenant } from '@layoutguard/db';
import { validateTargetUrl } from '@layoutguard/security';
import { getPlanLimits } from '../lib/plans.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateUuidParams } from '../middleware/security.js';
import {
  bulkImportSitemapPages,
  createMonitoredPageWithBaselineJob,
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
  })
  .strict();

const patchPageSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    scheduleCron: z.string().trim().min(1).max(100).nullable().optional(),
    maskSelectors: z.array(z.string().trim().min(1).max(256)).max(20).optional(),
    criticalSelectors: z.array(z.string().trim().min(1).max(256)).max(20).optional(),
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
      const { name, archived } = req.body as { name?: string; archived?: boolean };

      const row = await withTenant(pool, auth.userId, wid, (client) =>
        updateProject(client, pid, name ?? null, archived ?? null),
      );
      if (!row) {
        res.status(404).json({ error: { code: 'not_found', message: 'Project not found', requestId: req.id } });
        return;
      }
      res.json({ data: row, requestId: req.id });
    },
  );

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
        if (quota) {
          const limits = getPlanLimits(quota.plan);
          if (quota.page_count >= limits.maxPages) {
            return { limitReached: true as const, maxPages: limits.maxPages, plan: limits.label };
          }
        }
        const created = await createMonitoredPageWithBaselineJob(client, {
          workspaceId: wid,
          projectId: pid,
          url: body.url,
          normalizedUrl,
          label: body.label ?? null,
          scheduleCron: body.scheduleCron ?? null,
          timezone: body.timezone,
          maskSelectors: body.maskSelectors,
          criticalSelectors: body.criticalSelectors,
          thresholdPct: body.thresholdPct,
          approvedBy: auth.userId,
        });
        return { limitReached: false as const, created };
      });

      if (result.limitReached) {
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
        thresholdPct?: number;
      };

      const row = await withTenant(pool, auth.userId, wid, async (client) => {
        const r = await client.query(
          `UPDATE app.monitored_pages
           SET label = COALESCE($2, label),
               enabled = COALESCE($3, enabled),
               schedule_cron = CASE WHEN $4::boolean THEN $5 ELSE schedule_cron END,
               mask_selectors = COALESCE($6::jsonb, mask_selectors),
               critical_selectors = COALESCE($7::jsonb, critical_selectors),
               threshold_pct = COALESCE($8, threshold_pct),
               config_version = config_version + 1
           WHERE id = $1
           RETURNING id, label, enabled, schedule_cron, mask_selectors, critical_selectors, threshold_pct, config_version`,
          [
            pageId,
            b.label ?? null,
            b.enabled ?? null,
            b.scheduleCron !== undefined,
            b.scheduleCron ?? null,
            b.maskSelectors ? JSON.stringify(b.maskSelectors) : null,
            b.criticalSelectors ? JSON.stringify(b.criticalSelectors) : null,
            b.thresholdPct ?? null,
          ],
        );
        return r.rows[0] ?? null;
      });

      if (!row) {
        res.status(404).json({ error: { code: 'not_found', message: 'Page not found', requestId: req.id } });
        return;
      }
      res.json({ data: row, requestId: req.id });
    },
  );

  router.post('/:wid/pages/:pageId/checks', validateUuidParams('wid', 'pageId'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const pageId = req.params.pageId ?? '';
    const auth = req.auth!;

    const enqueued = await withTenant(pool, auth.userId, wid, (client) =>
      enqueueManualPageCheck(client, wid, pageId),
    );

    if (!enqueued) {
      res.status(404).json({ error: { code: 'not_found', message: 'Enabled page not found', requestId: req.id } });
      return;
    }
    res.status(202).json({ data: enqueued, requestId: req.id });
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
      res.status(202).json({ data: result, requestId: req.id });
    },
  );

  // ---- Bulk Run All Project Pages ----
  router.post('/:wid/projects/:pid/run-all', validateUuidParams('wid', 'pid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const pid = req.params.pid ?? '';
    const auth = req.auth!;
    const result = await withTenant(pool, auth.userId, wid, (client) =>
      enqueueAllProjectChecks(client, wid, pid),
    );
    res.status(202).json({ data: result, requestId: req.id });
  });

  return router;
}
