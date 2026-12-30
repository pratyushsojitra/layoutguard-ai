import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { ArtifactStore } from '@layoutguard/browser';
import type { AppEnv } from '@layoutguard/config';
import { withTenant } from '@layoutguard/db';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateUuidParams } from '../middleware/security.js';
import {
  acknowledgeIncident,
  approveBaselineFromIncident,
  findArtifactKey,
  findCheckRunById,
  listCheckRuns,
  listIncidents,
  listVisualDiffsByRun,
  markIncidentFixed,
} from '../repositories/runsIncidentsRepo.js';

const approveBaselineSchema = z
  .object({
    runId: z.string().uuid(),
    viewports: z.array(z.enum(['desktop', 'mobile'])).min(1).max(2),
  })
  .strict();

export function createRunsIncidentsRouter(
  pool: Pool,
  env: AppEnv,
  artifacts: ArtifactStore,
): Router {
  const router = Router();
  router.use(requireAuth(pool, env));

  router.get('/:wid/check-runs', validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const rows = await withTenant(pool, auth.userId, wid, (client) => listCheckRuns(client, wid));
    res.json({ data: rows, requestId: req.id });
  });

  router.get('/:wid/check-runs/:runId', validateUuidParams('wid', 'runId'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const runId = req.params.runId ?? '';
    const auth = req.auth!;
    const row = await withTenant(pool, auth.userId, wid, (client) => findCheckRunById(client, runId));
    if (!row) {
      res.status(404).json({ error: { code: 'not_found', message: 'Run not found', requestId: req.id } });
      return;
    }
    res.json({ data: row, requestId: req.id });
  });

  router.get('/:wid/check-runs/:runId/diffs', validateUuidParams('wid', 'runId'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const runId = req.params.runId ?? '';
    const auth = req.auth!;
    const rows = await withTenant(pool, auth.userId, wid, (client) =>
      listVisualDiffsByRun(client, runId),
    );
    res.json({ data: rows, requestId: req.id });
  });

  router.get(
    '/:wid/artifacts/:runId/:viewport/:kind',
    validateUuidParams('wid', 'runId'),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const runId = req.params.runId ?? '';
      const viewport = req.params.viewport ?? '';
      const kind = req.params.kind ?? '';
      const auth = req.auth!;

      if (!['desktop', 'mobile'].includes(viewport) || !['baseline', 'current', 'diff'].includes(kind)) {
        res.status(400).json({ error: { code: 'bad_request', message: 'Invalid artifact params', requestId: req.id } });
        return;
      }

      const key = await withTenant(pool, auth.userId, wid, (client) =>
        findArtifactKey(
          client,
          runId,
          viewport as 'desktop' | 'mobile',
          kind as 'baseline' | 'current' | 'diff',
        ),
      );

      if (!key) {
        res.status(404).json({ error: { code: 'not_found', message: 'Artifact not found', requestId: req.id } });
        return;
      }

      const bytes = await artifacts.getObject(key);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.send(bytes);
    },
  );

  router.get('/:wid/incidents', validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const rows = await withTenant(pool, auth.userId, wid, (client) => listIncidents(client, wid));
    res.json({ data: rows, requestId: req.id });
  });

  router.post(
    '/:wid/incidents/:incidentId/ack',
    validateUuidParams('wid', 'incidentId'),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const incidentId = req.params.incidentId ?? '';
      const auth = req.auth!;

      const row = await withTenant(pool, auth.userId, wid, (client) =>
        acknowledgeIncident(client, incidentId),
      );
      if (!row) {
        res.status(404).json({ error: { code: 'not_found', message: 'Open incident not found', requestId: req.id } });
        return;
      }
      res.json({ data: row, requestId: req.id });
    },
  );

  router.post(
    '/:wid/incidents/:incidentId/mark-fixed',
    validateUuidParams('wid', 'incidentId'),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const incidentId = req.params.incidentId ?? '';
      const auth = req.auth!;

      const row = await withTenant(pool, auth.userId, wid, (client) =>
        markIncidentFixed(client, incidentId),
      );
      if (!row) {
        res.status(404).json({ error: { code: 'not_found', message: 'Active incident not found', requestId: req.id } });
        return;
      }
      res.json({ data: row, requestId: req.id });
    },
  );

  router.post(
    '/:wid/incidents/:incidentId/approve-baseline',
    validateUuidParams('wid', 'incidentId'),
    validateBody(approveBaselineSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const incidentId = req.params.incidentId ?? '';
      const auth = req.auth!;
      const { runId, viewports } = req.body as {
        runId: string;
        viewports: Array<'desktop' | 'mobile'>;
      };

      const approved = await withTenant(pool, auth.userId, wid, (client) =>
        approveBaselineFromIncident(client, wid, incidentId, runId, viewports, auth.userId),
      );

      if (!approved) {
        res.status(404).json({ error: { code: 'not_found', message: 'Incident not found', requestId: req.id } });
        return;
      }
      res.json({ data: approved, requestId: req.id });
    },
  );

  return router;
}
