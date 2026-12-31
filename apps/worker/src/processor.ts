import type { Pool } from 'pg';
import { resolveFinalVerdict, type VisionAnalyzer, type VisionDiagnosticsInput } from '@layoutguard/ai';
import type { ArtifactStore, IsolatedBrowserRunner } from '@layoutguard/browser';
import { comparePngBuffers, evaluateStageOneGate, type LayoutFindingInput } from '@layoutguard/diff';
import { decryptJson } from '@layoutguard/security';
import type { ClaimedJob } from './queue.js';
import type { CircuitBreaker } from './notifier.js';

interface PageRow {
  id: string;
  workspace_id: string;
  project_id?: string;
  url: string;
  mask_selectors: string[];
  critical_selectors: string[];
  threshold_pct: string;
  wait_for_selector?: string | null;
  wait_ms?: number | null;
  created_by?: string | null;
}

interface ProjectAuthRow {
  ignore_hosts?: string[];
  auth_ciphertext?: Buffer | null;
  auth_nonce?: Buffer | null;
}

export interface ProcessorDeps {
  pool: Pool;
  runner: IsolatedBrowserRunner;
  artifacts: ArtifactStore;
  vision: VisionAnalyzer;
  circuitBreaker: CircuitBreaker;
  encryptionKeyBase64?: string;
  globalDailyAiBudget?: number;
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
    `SELECT id, workspace_id, project_id, url, mask_selectors, critical_selectors, threshold_pct::text, wait_for_selector, wait_ms, created_by
     FROM app.monitored_pages WHERE id = $1`,
    [pageId],
  );
  const page = pageRes.rows[0];
  if (!page) {
    throw new Error('page_not_found');
  }

  let ignoreHosts: string[] = [];
  let authHeaders: Record<string, string> | undefined;
  let authCookies: Array<{ name: string; value: string; path?: string }> | undefined;
  if (page.project_id) {
    const projRes = await deps.pool.query<ProjectAuthRow>(
      'SELECT ignore_hosts, auth_ciphertext, auth_nonce FROM app.projects WHERE id = $1',
      [page.project_id],
    );
    const proj = projRes.rows[0];
    ignoreHosts = Array.isArray(proj?.ignore_hosts) ? proj.ignore_hosts : [];
    if (proj?.auth_ciphertext && proj?.auth_nonce && deps.encryptionKeyBase64) {
      const creds = decryptJson<{
        headers?: Record<string, string>;
        cookies?: Array<{ name: string; value: string; path?: string }>;
      }>(
        proj.auth_ciphertext,
        proj.auth_nonce,
        deps.encryptionKeyBase64,
        `${page.workspace_id}:${page.project_id}`,
      );
      authHeaders = creds.headers;
      authCookies = creds.cookies;
    }
  }

  await deps.pool.query("UPDATE app.check_runs SET status = 'running', started_at = now() WHERE id = $1", [
    runId,
  ]);

  const captures = await deps.runner.capturePage({
    targetUrl: page.url,
    maskSelectors: page.mask_selectors,
    criticalSelectors: page.critical_selectors,
    ignoreHosts,
    ...(page.wait_for_selector ? { waitForSelector: page.wait_for_selector } : {}),
    ...(page.wait_ms != null ? { waitMs: page.wait_ms } : {}),
    ...(authHeaders ? { authHeaders } : {}),
    ...(authCookies ? { authCookies } : {}),
  });

  // Check if baselines exist for this page; if initial baseline run, store and mark baseline_created.
  const existingBaselines = await deps.pool.query<{
    viewport: 'desktop' | 'mobile';
    artifact_key: string;
    dom_hash: string;
    console_signatures?: string[];
    network_signatures?: string[];
  }>(
    `SELECT DISTINCT ON (viewport) viewport, artifact_key, dom_hash, console_signatures, network_signatures
     FROM app.baselines
     WHERE page_id = $1
     ORDER BY viewport, approved_at DESC`,
    [pageId],
  );

  if (isBaseline || existingBaselines.rows.length === 0) {
    let approverId = approvedBy ?? page.created_by ?? null;
    if (!approverId) {
      const ownerRes = await deps.pool.query<{ user_id: string }>(
        `SELECT user_id FROM app.workspace_members
         WHERE workspace_id = $1 AND role = 'owner'
         ORDER BY created_at ASC LIMIT 1`,
        [page.workspace_id],
      );
      approverId = ownerRes.rows[0]?.user_id ?? null;
    }
    if (!approverId) {
      throw new Error('missing_baseline_approver');
    }

    for (const cap of captures) {
      const key = `${page.workspace_id}/baselines/${pageId}/${runId}-${cap.viewport}.png`;
      await deps.artifacts.putObject(key, cap.pngBuffer, 'image/png');
      await deps.pool.query(
        `INSERT INTO app.baselines
           (workspace_id, page_id, viewport, artifact_key, dom_hash, browser_version, mask_config_version, approved_by, console_signatures, network_signatures)
         VALUES ($1, $2, $3, $4, $5, 'playwright', 1, $6, $7::jsonb, $8::jsonb)`,
        [
          page.workspace_id,
          pageId,
          cap.viewport,
          key,
          cap.domHash,
          approverId,
          JSON.stringify(cap.newConsoleErrors),
          JSON.stringify(cap.criticalNetworkFailures),
        ],
      );
    }

    await deps.pool.query(
      "UPDATE app.check_runs SET status = 'baseline_created', finished_at = now() WHERE id = $1",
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
const STATUS_PRIORITY: Record<
  'passed' | 'passed_noise_ignored' | 'analysis_skipped_quota' | 'analysis_failed' | 'regression',
  number
> = {
  passed: 1,
  passed_noise_ignored: 2,
  analysis_skipped_quota: 3,
  analysis_failed: 4,
  regression: 5,
};

function mergeRunStatus(
  current: 'passed' | 'passed_noise_ignored' | 'regression' | 'analysis_failed' | 'analysis_skipped_quota',
  candidate: 'passed' | 'passed_noise_ignored' | 'regression' | 'analysis_failed' | 'analysis_skipped_quota',
) {
  return STATUS_PRIORITY[candidate] > STATUS_PRIORITY[current] ? candidate : current;
}
  let aiPromptTokens = 0;
  let aiCompletionTokens = 0;
  const savedArtifacts: Array<{ key: string; kind: 'current' | 'diff'; bytes: number }> = [];
  let finalStatus:
    | 'passed'
    | 'passed_noise_ignored'
    | 'regression'
    | 'analysis_failed'
    | 'analysis_skipped_quota' = 'passed';
  let regressionDetected = false;
  let topSeverity: 'critical' | 'high' | 'medium' | 'low' = 'low';
  let incidentSummary = '';

  const baselineMap = new Map(existingBaselines.rows.map((b) => [b.viewport, b]));

  let baselineRecaptured = 0;
  const allLayoutIssues: LayoutFindingInput[] = [];
  for (const cap of captures) {
    maxLoadTimeMs = Math.max(maxLoadTimeMs, cap.loadTimeMs);
    allMissingSelectors.push(...cap.missingCriticalSelectors);
    allLayoutIssues.push(...cap.layoutIssues);
    const base = baselineMap.get(cap.viewport as 'desktop' | 'mobile');
    if (!base) continue;

    const baseConsoleSet = new Set(base.console_signatures ?? []);
    const baseNetworkSet = new Set(base.network_signatures ?? []);
    const netNewConsoleErrors = cap.newConsoleErrors.filter((e) => !baseConsoleSet.has(e));
    const netNewNetworkFailures = cap.criticalNetworkFailures.filter((e) => !baseNetworkSet.has(e));

    allConsoleErrors.push(...netNewConsoleErrors);
    allNetworkFailures.push(...netNewNetworkFailures);

    let basePng: Buffer;
    try {
      basePng = await deps.artifacts.getObject(base.artifact_key);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        let approverId = approvedBy ?? page.created_by ?? null;
        if (!approverId) {
          const ownerRes = await deps.pool.query<{ user_id: string }>(
            `SELECT user_id FROM app.workspace_members
             WHERE workspace_id = $1 AND role = 'owner'
             ORDER BY created_at ASC LIMIT 1`,
            [page.workspace_id],
          );
          approverId = ownerRes.rows[0]?.user_id ?? null;
        }
        if (approverId) {
          const freshKey = `${page.workspace_id}/baselines/${pageId}/${runId}-${cap.viewport}.png`;
          await deps.artifacts.putObject(freshKey, cap.pngBuffer, 'image/png');
          await deps.pool.query(
            `INSERT INTO app.baselines
               (workspace_id, page_id, viewport, artifact_key, dom_hash, browser_version, mask_config_version, approved_by, console_signatures, network_signatures)
             VALUES ($1, $2, $3, $4, $5, 'playwright', 1, $6, $7::jsonb, $8::jsonb)`,
            [
              page.workspace_id,
              pageId,
              cap.viewport,
              freshKey,
              cap.domHash,
              approverId,
              JSON.stringify(cap.newConsoleErrors),
              JSON.stringify(cap.criticalNetworkFailures),
            ],
          );
          baselineRecaptured++;
          continue;
        }
      }
      throw err;
    }
    const curKey = `${page.workspace_id}/runs/${runId}/${cap.viewport}.png`;
    await deps.artifacts.putObject(curKey, cap.pngBuffer, 'image/png');
    savedArtifacts.push({ key: curKey, kind: 'current', bytes: cap.pngBuffer.length });

    const diff = comparePngBuffers(basePng, cap.pngBuffer);
    let diffKey: string | null = null;
    if (diff.diffPngBuffer) {
      diffKey = `${page.workspace_id}/runs/${runId}/${cap.viewport}-diff.png`;
      await deps.artifacts.putObject(diffKey, diff.diffPngBuffer, 'image/png');
      savedArtifacts.push({ key: diffKey, kind: 'diff', bytes: diff.diffPngBuffer.length });
    }

    const domChanged = base.dom_hash !== cap.domHash;
    maxPixelDiff = Math.max(maxPixelDiff, diff.pixelDiffPct);
    anyDomChanged = anyDomChanged || domChanged;
    totalConsoleErrors += netNewConsoleErrors.length;
    totalNetworkFailures += netNewNetworkFailures.length;

    const gate = evaluateStageOneGate({
      pixelDiffPct: diff.pixelDiffPct,
      thresholdPct: Number(page.threshold_pct),
      dimensionMismatch: diff.dimensionMismatch,
      heightChanged: diff.heightChanged,
      domChanged,
      newConsoleErrors: netNewConsoleErrors.length,
      criticalNetworkFailures: netNewNetworkFailures.length,
      missingCriticalSelectors: cap.missingCriticalSelectors,
      layoutIssues: cap.layoutIssues,
    });

    let findings: unknown[] = [];

    if (gate.shouldCallVision) {
      const diagnostics: VisionDiagnosticsInput = {
        newConsoleErrors: netNewConsoleErrors,
        criticalNetworkFailures: netNewNetworkFailures,
        domChanges: [
          ...(domChanged ? ['dom_structure_changed'] : []),
          ...(diff.heightChanged ? ['height_changed'] : []),
        ],
        missingCriticalSelectors: cap.missingCriticalSelectors,
        layoutIssues: cap.layoutIssues,
      };

      if (!deps.circuitBreaker.canExecute()) {
        if (gate.deterministicSeverity !== 'low') {
          finalStatus = 'regression';
          regressionDetected = true;
          topSeverity = gate.deterministicSeverity;
        } else {
          finalStatus = 'analysis_failed';
        }
      } else {
        const wsQuotaRes = await deps.pool.query<{ monthly_ai_used: number }>(
          `UPDATE app.workspaces
           SET monthly_ai_used = CASE WHEN monthly_ai_period = (date_trunc('month', now() AT TIME ZONE 'UTC'))::date
                                      THEN monthly_ai_used + 1 ELSE 1 END,
               monthly_ai_period = (date_trunc('month', now() AT TIME ZONE 'UTC'))::date
           WHERE id = $1
             AND (monthly_ai_period <> (date_trunc('month', now() AT TIME ZONE 'UTC'))::date OR monthly_ai_used < monthly_ai_limit)
           RETURNING monthly_ai_used`,
          [page.workspace_id],
        );
        const globalBudget = deps.globalDailyAiBudget ?? 1000;
        let globalOk = wsQuotaRes.rows.length > 0;
        if (globalOk) {
          const globalRes = await deps.pool.query<{ calls_used: number }>(
            `INSERT INTO app.ai_global_daily_budget (day, calls_used, budget_limit)
             VALUES ((now() AT TIME ZONE 'UTC')::date, 1, $1)
             ON CONFLICT (day) DO UPDATE
             SET calls_used = app.ai_global_daily_budget.calls_used + 1,
                 budget_limit = EXCLUDED.budget_limit,
                 updated_at = now()
             WHERE app.ai_global_daily_budget.calls_used < $1
             RETURNING calls_used`,
            [globalBudget],
          );
          globalOk = globalRes.rows.length > 0;
        }

        if (!globalOk) {
          finalStatus = mergeRunStatus(finalStatus, 'analysis_skipped_quota');
          const detVerdict = resolveFinalVerdict([], diagnostics);
          findings = detVerdict.findings;
          if (detVerdict.outcome === 'regression') {
            regressionDetected = true;
            topSeverity = detVerdict.severity;
            incidentSummary = detVerdict.findings.map((f) => f.humanSummary).join(' | ').slice(0, 500);
          }
        } else {
          try {
            aiCalled = true;
            let aiFindings;
            if (deps.vision.analyzeWithUsage) {
              const res = await deps.vision.analyzeWithUsage({
                baselineImage: basePng,
                currentImage: cap.pngBuffer,
                viewport: { width: cap.width, height: cap.height },
                diagnostics,
              });
              aiFindings = res.findings;
              aiPromptTokens += res.usage.promptTokens;
              aiCompletionTokens += res.usage.completionTokens;
            } else {
              aiFindings = await deps.vision.analyze({
                baselineImage: basePng,
                currentImage: cap.pngBuffer,
                viewport: { width: cap.width, height: cap.height },
                diagnostics,
              });
            }
            deps.circuitBreaker.recordSuccess();

            const verdict = resolveFinalVerdict(aiFindings, diagnostics);
            findings = verdict.findings;

            if (verdict.outcome === 'regression') {
              finalStatus = mergeRunStatus(finalStatus, 'regression');
              regressionDetected = true;
              topSeverity = verdict.severity;
              incidentSummary = verdict.findings.map((f) => f.humanSummary).join(' | ').slice(0, 500);
            } else {
              finalStatus = mergeRunStatus(finalStatus, 'passed_noise_ignored');
            }
          } catch {
            deps.circuitBreaker.recordFailure();
            // Refund workspace + global AI quota on failure before/during provider call
            aiCalled = false;
            await deps.pool.query(
              `UPDATE app.ai_global_daily_budget
               SET calls_used = GREATEST(0, calls_used - 1)
               WHERE day = (now() AT TIME ZONE 'UTC')::date`,
            ).catch(() => {});
            await deps.pool.query(
              `UPDATE app.workspaces
               SET monthly_ai_used = GREATEST(0, monthly_ai_used - 1)
               WHERE id = $1`,
              [page.workspace_id],
            ).catch(() => {});

            if (gate.deterministicSeverity !== 'low') {
              finalStatus = mergeRunStatus(finalStatus, 'regression');
              regressionDetected = true;
              topSeverity = gate.deterministicSeverity;
            } else {
              finalStatus = mergeRunStatus(finalStatus, 'analysis_failed');
            }
          }
        }
      }
    }

    for (const art of savedArtifacts) {
      await deps.pool.query(
        `INSERT INTO app.artifacts (key, workspace_id, run_id, kind, bytes)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (key) DO UPDATE SET bytes = EXCLUDED.bytes`,
        [art.key, page.workspace_id, runId, art.kind, art.bytes],
      ).catch(() => {});
    }

    await deps.pool.query(
      `INSERT INTO app.visual_diffs
         (workspace_id, run_id, viewport, baseline_artifact_key, current_artifact_key, diff_artifact_key, pixel_diff_pct, findings)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       ON CONFLICT (run_id, viewport) DO UPDATE SET
         baseline_artifact_key = EXCLUDED.baseline_artifact_key,
         current_artifact_key = EXCLUDED.current_artifact_key,
         diff_artifact_key = EXCLUDED.diff_artifact_key,
         pixel_diff_pct = EXCLUDED.pixel_diff_pct,
         findings = EXCLUDED.findings`,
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

  if (baselineRecaptured > 0 && savedArtifacts.length === 0) {
    await deps.pool.query(
      "UPDATE app.check_runs SET status = 'baseline_created', finished_at = now() WHERE id = $1",
      [runId],
    );
    return;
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
           ai_prompt_tokens = $9,
           ai_completion_tokens = $10,
           diagnostics = $11::jsonb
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
        aiPromptTokens,
        aiCompletionTokens,
        JSON.stringify({
          loadTimeMs: maxLoadTimeMs,
          consoleErrors: [...new Set(allConsoleErrors)].slice(0, 10),
          networkFailures: [...new Set(allNetworkFailures)].slice(0, 10),
          missingSelectors: [...new Set(allMissingSelectors)].slice(0, 10),
          layoutIssues: allLayoutIssues.slice(0, 10),
        }),
      ],
    );

    if (regressionDetected || finalStatus === 'regression') {
      await client.query(`UPDATE app.monitored_pages SET consecutive_passes = 0 WHERE id = $1`, [pageId]).catch(() => {});
      const fingerprint = `page:${pageId}:regression`;
      const incRes = await client.query<{ id: string; needs_reminder: boolean }>(
        `INSERT INTO app.incidents
           (workspace_id, page_id, first_run_id, latest_run_id, status, severity, title, summary, fingerprint, last_reminded_at)
         VALUES ($1, $2, $3, $3, 'open', $4, $5, $6, $7, now())
         ON CONFLICT (workspace_id, fingerprint) WHERE status IN ('open', 'acknowledged')
         DO UPDATE SET
           latest_run_id = EXCLUDED.latest_run_id,
           summary = EXCLUDED.summary,
           severity = EXCLUDED.severity
         RETURNING id, (last_reminded_at IS NOT NULL AND last_reminded_at < now() - interval '24 hours') AS needs_reminder`,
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
      const needsReminder = incRes.rows[0]?.needs_reminder ?? false;
      const dayBucket = new Date().toISOString().slice(0, 10);
      const idemSuffix = needsReminder ? `reminder:${dayBucket}` : topSeverity;
      if (needsReminder) {
        await client.query(`UPDATE app.incidents SET last_reminded_at = now() WHERE id = $1`, [incidentId]);
      }

      await client.query(
        `INSERT INTO app.notifications (workspace_id, incident_id, channel_id, payload, idempotency_key)
         SELECT c.workspace_id, $2::uuid, c.id,
                $3::jsonb || jsonb_build_object('deliveryMode', CASE WHEN c.digest_enabled THEN 'digest' ELSE 'immediate' END),
                $2::text || ':' || c.id::text || ':' || $4::text
         FROM app.channels c
         WHERE c.workspace_id = $1 AND c.enabled = true
         ON CONFLICT (workspace_id, idempotency_key) DO NOTHING`,
        [
          page.workspace_id,
          incidentId,
          JSON.stringify({
            title: needsReminder ? `Persistent regression (>24h) on ${page.url}` : `Regression detected on ${page.url}`,
            summary: incidentSummary || 'Visual/functional check failed.',
            severity: topSeverity,
            pageUrl: page.url,
          }),
          idemSuffix,
        ],
      );
    } else if (finalStatus === 'passed' || finalStatus === 'passed_noise_ignored') {
      const passRes = await client.query<{ consecutive_passes: number }>(
        `UPDATE app.monitored_pages
         SET consecutive_passes = consecutive_passes + 1
         WHERE id = $1
         RETURNING consecutive_passes`,
        [pageId],
      ).catch(() => ({ rows: [] as Array<{ consecutive_passes: number }> }));

      if ((passRes.rows[0]?.consecutive_passes ?? 0) >= 2) {
        const resolvedInc = await client.query<{ id: string }>(
          `UPDATE app.incidents
           SET status = 'auto_resolved', resolved_at = now()
           WHERE workspace_id = $1 AND page_id = $2 AND status = 'open'
           RETURNING id`,
          [page.workspace_id, pageId],
        );
        for (const inc of resolvedInc.rows) {
          await client.query(
            `INSERT INTO app.audit_logs (workspace_id, action, resource_type, resource_id, metadata)
             VALUES ($1, 'incident.auto_resolved', 'incident', $2, $3::jsonb)`,
            [page.workspace_id, inc.id, JSON.stringify({ runId, pageId })],
          );
          await client.query(
            `INSERT INTO app.notifications (workspace_id, incident_id, channel_id, payload, idempotency_key)
             SELECT c.workspace_id, $2::uuid, c.id, $3::jsonb, $2::text || ':' || c.id::text || ':resolved'
             FROM app.channels c
             WHERE c.workspace_id = $1 AND c.enabled = true
             ON CONFLICT (workspace_id, idempotency_key) DO NOTHING`,
            [
              page.workspace_id,
              inc.id,
              JSON.stringify({
                title: `Recovered: ${page.url}`,
                summary: '2 consecutive checks passed with no regression.',
                severity: 'low',
                pageUrl: page.url,
              }),
            ],
          );
        }
      }
    }

    await client.query(
      `INSERT INTO app.daily_stats (workspace_id, day, checks_total, regressions, ai_calls)
       VALUES ($1, (now() AT TIME ZONE 'UTC')::date, 1, $2, $3)
       ON CONFLICT (workspace_id, day) DO UPDATE SET
         checks_total = app.daily_stats.checks_total + 1,
         regressions = app.daily_stats.regressions + EXCLUDED.regressions,
         ai_calls = app.daily_stats.ai_calls + EXCLUDED.ai_calls`,
      [page.workspace_id, regressionDetected || finalStatus === 'regression' ? 1 : 0, aiCalled ? 1 : 0],
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
