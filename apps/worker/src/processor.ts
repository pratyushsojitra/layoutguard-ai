import type { Pool } from 'pg';
import { resolveFinalVerdict, type VisionAnalyzer, type VisionDiagnosticsInput } from '@layoutguard/ai';
import type { ArtifactStore, IsolatedBrowserRunner } from '@layoutguard/browser';
import { comparePngBuffers, evaluateStageOneGate } from '@layoutguard/diff';
import type { ClaimedJob } from './queue.js';
import type { CircuitBreaker } from './notifier.js';

interface PageRow {
  id: string;
  workspace_id: string;
  url: string;
  mask_selectors: string[];
  critical_selectors: string[];
  threshold_pct: string;
}

export interface ProcessorDeps {
  pool: Pool;
  runner: IsolatedBrowserRunner;
  artifacts: ArtifactStore;
  vision: VisionAnalyzer;
  circuitBreaker: CircuitBreaker;
}

export async function processCheckJob(job: ClaimedJob, deps: ProcessorDeps): Promise<void> {
  const payload = job.payload as {
    runId: string;
    pageId: string;
    isBaseline?: boolean;
    approvedBy?: string;
  };
  const { runId, pageId, isBaseline = false, approvedBy } = payload;

  const pageRes = await deps.pool.query<PageRow>(
    `SELECT id, workspace_id, url, mask_selectors, critical_selectors, threshold_pct::text
     FROM app.monitored_pages WHERE id = $1`,
    [pageId],
  );
  const page = pageRes.rows[0];
  if (!page) {
    throw new Error('page_not_found');
  }

  await deps.pool.query("UPDATE app.check_runs SET status = 'running', started_at = now() WHERE id = $1", [
    runId,
  ]);

  const captures = await deps.runner.capturePage({
    targetUrl: page.url,
    maskSelectors: page.mask_selectors,
    criticalSelectors: page.critical_selectors,
  });

  // Check if baselines exist for this page; if initial baseline run, store and mark passed.
  const existingBaselines = await deps.pool.query<{
    viewport: 'desktop' | 'mobile';
    artifact_key: string;
    dom_hash: string;
  }>(
    `SELECT DISTINCT ON (viewport) viewport, artifact_key, dom_hash
     FROM app.baselines
     WHERE page_id = $1
     ORDER BY viewport, approved_at DESC`,
    [pageId],
  );

  if (isBaseline || existingBaselines.rows.length === 0) {
    const memberRes = await deps.pool.query<{ user_id: string }>(
      'SELECT approved_by AS user_id FROM app.baselines WHERE workspace_id = $1 LIMIT 1',
      [page.workspace_id],
    );
    const approverId = approvedBy ?? memberRes.rows[0]?.user_id;

    for (const cap of captures) {
      const key = `${page.workspace_id}/baselines/${pageId}/${runId}-${cap.viewport}.png`;
      await deps.artifacts.putObject(key, cap.pngBuffer, 'image/png');
      if (approverId) {
        await deps.pool.query(
          `INSERT INTO app.baselines
             (workspace_id, page_id, viewport, artifact_key, dom_hash, browser_version, mask_config_version, approved_by)
           VALUES ($1, $2, $3, $4, $5, 'playwright', 1, $6)`,
          [page.workspace_id, pageId, cap.viewport, key, cap.domHash, approverId],
        );
      }
    }

    await deps.pool.query(
      "UPDATE app.check_runs SET status = 'passed', finished_at = now() WHERE id = $1",
      [runId],
    );
    return;
  }

  let maxPixelDiff = 0;
  let maxLoadTimeMs = 0;
  let anyDomChanged = false;
  let totalConsoleErrors = 0;
  let totalNetworkFailures = 0;
  const allConsoleErrors: string[] = [];
  const allNetworkFailures: string[] = [];
  const allMissingSelectors: string[] = [];
  let aiCalled = false;
  let finalStatus: 'passed' | 'passed_noise_ignored' | 'regression' | 'analysis_failed' = 'passed';
  let topSeverity: 'critical' | 'high' | 'medium' | 'low' = 'low';
  let incidentSummary = '';

  const baselineMap = new Map(existingBaselines.rows.map((b) => [b.viewport, b]));

  for (const cap of captures) {
    maxLoadTimeMs = Math.max(maxLoadTimeMs, cap.loadTimeMs);
    allConsoleErrors.push(...cap.newConsoleErrors);
    allNetworkFailures.push(...cap.criticalNetworkFailures);
    allMissingSelectors.push(...cap.missingCriticalSelectors);
    const base = baselineMap.get(cap.viewport);
    if (!base) continue;

    const basePng = await deps.artifacts.getObject(base.artifact_key);
    const curKey = `${page.workspace_id}/runs/${runId}/${cap.viewport}.png`;
    await deps.artifacts.putObject(curKey, cap.pngBuffer, 'image/png');

    const diff = comparePngBuffers(basePng, cap.pngBuffer);
    let diffKey: string | null = null;
    if (diff.diffPngBuffer) {
      diffKey = `${page.workspace_id}/runs/${runId}/${cap.viewport}-diff.png`;
      await deps.artifacts.putObject(diffKey, diff.diffPngBuffer, 'image/png');
    }

    const domChanged = base.dom_hash !== cap.domHash;
    maxPixelDiff = Math.max(maxPixelDiff, diff.pixelDiffPct);
    anyDomChanged = anyDomChanged || domChanged;
    totalConsoleErrors += cap.newConsoleErrors.length;
    totalNetworkFailures += cap.criticalNetworkFailures.length;

    const gate = evaluateStageOneGate({
      pixelDiffPct: diff.pixelDiffPct,
      thresholdPct: Number(page.threshold_pct),
      dimensionMismatch: diff.dimensionMismatch,
      domChanged,
      newConsoleErrors: cap.newConsoleErrors.length,
      criticalNetworkFailures: cap.criticalNetworkFailures.length,
      missingCriticalSelectors: cap.missingCriticalSelectors,
    });

    let findings: unknown[] = [];

    if (gate.shouldCallVision) {
      const diagnostics: VisionDiagnosticsInput = {
        newConsoleErrors: cap.newConsoleErrors,
        criticalNetworkFailures: cap.criticalNetworkFailures,
        domChanges: domChanged ? ['dom_structure_changed'] : [],
        missingCriticalSelectors: cap.missingCriticalSelectors,
      };

      if (!deps.circuitBreaker.canExecute()) {
        finalStatus = gate.hasDeterministicCriticalError ? 'regression' : 'analysis_failed';
      } else {
        try {
          aiCalled = true;
          const aiFindings = await deps.vision.analyze({
            baselineImage: basePng,
            currentImage: cap.pngBuffer,
            viewport: { width: cap.width, height: cap.height },
            diagnostics,
          });
          deps.circuitBreaker.recordSuccess();

          const verdict = resolveFinalVerdict(aiFindings, diagnostics);
          findings = verdict.findings;

          if (verdict.outcome === 'regression') {
            finalStatus = 'regression';
            topSeverity = verdict.severity;
            incidentSummary = verdict.findings.map((f) => f.humanSummary).join(' | ').slice(0, 500);
          } else if (finalStatus === 'passed') {
            finalStatus = 'passed_noise_ignored';
          }
        } catch {
          deps.circuitBreaker.recordFailure();
          finalStatus = gate.hasDeterministicCriticalError ? 'regression' : 'analysis_failed';
        }
      }
    }

    await deps.pool.query(
      `INSERT INTO app.visual_diffs
         (workspace_id, run_id, viewport, baseline_artifact_key, current_artifact_key, diff_artifact_key, pixel_diff_pct, findings)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        page.workspace_id,
        runId,
        cap.viewport,
        base.artifact_key,
        curKey,
        diffKey,
        diff.pixelDiffPct,
        JSON.stringify(findings),
      ],
    );
  }

  const client = await deps.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE app.check_runs
       SET status = $2::app.run_status,
           finished_at = now(),
           pixel_diff_pct = $3,
           dom_changed = $4,
           new_console_errors = $5,
           critical_network_failures = $6,
           ai_called = $7,
           ai_model = $8,
           diagnostics = $9::jsonb
       WHERE id = $1`,
      [
        runId,
        finalStatus,
        maxPixelDiff,
        anyDomChanged,
        totalConsoleErrors,
        totalNetworkFailures,
        aiCalled,
        aiCalled ? deps.vision.modelName : null,
        JSON.stringify({
          loadTimeMs: maxLoadTimeMs,
          consoleErrors: [...new Set(allConsoleErrors)].slice(0, 10),
          networkFailures: [...new Set(allNetworkFailures)].slice(0, 10),
          missingSelectors: [...new Set(allMissingSelectors)].slice(0, 10),
        }),
      ],
    );

    if (finalStatus === 'regression') {
      const fingerprint = `page:${pageId}:regression`;
      const incRes = await client.query<{ id: string }>(
        `INSERT INTO app.incidents
           (workspace_id, page_id, first_run_id, latest_run_id, status, severity, title, summary, fingerprint)
         VALUES ($1, $2, $3, $3, 'open', $4, $5, $6, $7)
         ON CONFLICT (workspace_id, fingerprint) WHERE status IN ('open', 'acknowledged')
         DO UPDATE SET latest_run_id = EXCLUDED.latest_run_id, summary = EXCLUDED.summary
         RETURNING id`,
        [
          page.workspace_id,
          pageId,
          runId,
          topSeverity,
          `Visual regression on ${page.url}`.slice(0, 200),
          incidentSummary || 'Regression detected during scheduled/manual check.',
          fingerprint,
        ],
      );

      const incidentId = incRes.rows[0]!.id;
      await client.query(
        `INSERT INTO app.notifications (workspace_id, incident_id, channel_id, payload, idempotency_key)
         SELECT c.workspace_id, $2, c.id, $3::jsonb, $2 || ':' || c.id || ':v1'
         FROM app.channels c
         WHERE c.workspace_id = $1 AND c.enabled = true
         ON CONFLICT (workspace_id, idempotency_key) DO NOTHING`,
        [
          page.workspace_id,
          incidentId,
          JSON.stringify({
            title: `Regression detected on ${page.url}`,
            summary: incidentSummary || 'Visual/functional check failed.',
            severity: topSeverity,
            pageUrl: page.url,
          }),
        ],
      );
    }

    await client.query(
      `INSERT INTO app.daily_stats (workspace_id, day, checks_total, regressions, ai_calls)
       VALUES ($1, (now() AT TIME ZONE 'UTC')::date, 1, $2, $3)
       ON CONFLICT (workspace_id, day) DO UPDATE SET
         checks_total = app.daily_stats.checks_total + 1,
         regressions = app.daily_stats.regressions + EXCLUDED.regressions,
         ai_calls = app.daily_stats.ai_calls + EXCLUDED.ai_calls`,
      [page.workspace_id, finalStatus === 'regression' ? 1 : 0, aiCalled ? 1 : 0],
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
