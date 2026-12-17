import type { Pool } from 'pg';
import type { IsolatedBrowserRunner, LayoutIssue, ViewportCapture } from '@layoutguard/browser';

export interface PublicAuditIssue extends LayoutIssue {
  viewport: 'desktop' | 'mobile';
}

export interface PublicAuditSummary {
  healthScore: number;
  desktopLoadMs: number;
  mobileLoadMs: number;
  consoleErrorsCount: number;
  networkFailuresCount: number;
  consoleErrors: string[];
  networkFailures: string[];
  layoutIssues: PublicAuditIssue[];
  previews: {
    desktop?: string;
    mobile?: string;
  };
  viewportsChecked: Array<'desktop' | 'mobile'>;
  completedAt: string;
}

export function buildPublicAuditSummary(captures: ViewportCapture[]): PublicAuditSummary {
  const desktop = captures.find((c) => c.viewport === 'desktop');
  const mobile = captures.find((c) => c.viewport === 'mobile');
  const consoleErrors = [...new Set(captures.flatMap((c) => c.newConsoleErrors))];
  const networkFailures = [...new Set(captures.flatMap((c) => c.criticalNetworkFailures))];
  const layoutIssues: PublicAuditIssue[] = captures.flatMap((c) =>
    (c.layoutIssues ?? []).map((issue) => ({ ...issue, viewport: c.viewport })),
  );
  const maxLoadMs = Math.max(...captures.map((c) => c.loadTimeMs), 0);

  let score = 100;
  score -= Math.min(40, consoleErrors.length * 10);
  score -= Math.min(50, networkFailures.length * 25);
  for (const issue of layoutIssues) {
    score -= issue.severity === 'critical' ? 20 : issue.severity === 'high' ? 12 : 5;
  }
  if (maxLoadMs > 5000) {
    score -= 15;
  } else if (maxLoadMs > 3000) {
    score -= 5;
  }

  const previews: PublicAuditSummary['previews'] = {};
  if (desktop?.previewJpegBase64) {
    previews.desktop = `data:image/jpeg;base64,${desktop.previewJpegBase64}`;
  }
  if (mobile?.previewJpegBase64) {
    previews.mobile = `data:image/jpeg;base64,${mobile.previewJpegBase64}`;
  }

  return {
    healthScore: Math.max(0, score),
    desktopLoadMs: desktop?.loadTimeMs ?? 0,
    mobileLoadMs: mobile?.loadTimeMs ?? 0,
    consoleErrorsCount: consoleErrors.length,
    networkFailuresCount: networkFailures.length,
    consoleErrors: consoleErrors.slice(0, 5),
    networkFailures: networkFailures.slice(0, 5),
    layoutIssues: layoutIssues.slice(0, 8),
    previews,
    viewportsChecked: captures.map((c) => c.viewport),
    completedAt: new Date().toISOString(),
  };
}

/**
 * Claims and executes at most one queued public instant audit using the isolated ra_public_audit pool.
 */
export async function processNextPublicAudit(
  publicAuditPool: Pool,
  runner: IsolatedBrowserRunner,
): Promise<boolean> {
  const client = await publicAuditPool.connect();
  let audit: { id: string; target_url: string } | undefined;

  try {
    await client.query('BEGIN');
    const claim = await client.query<{ id: string; target_url: string }>(
      `SELECT id, target_url
       FROM public_audit.audits
       WHERE status = 'queued' AND expires_at > now()
       ORDER BY created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
    );
    audit = claim.rows[0];
    if (!audit) {
      await client.query('COMMIT');
      return false;
    }

    await client.query("UPDATE public_audit.audits SET status = 'running' WHERE id = $1", [audit.id]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  try {
    const captures = await runner.capturePage({
      targetUrl: audit.target_url,
      maskSelectors: [],
      criticalSelectors: [],
      capturePreview: true,
    });
    const summary = buildPublicAuditSummary(captures);
    await publicAuditPool.query(
      "UPDATE public_audit.audits SET status = 'completed', summary = $2::jsonb WHERE id = $1",
      [audit.id, JSON.stringify(summary)],
    );
  } catch (err: unknown) {
    const failureCode = err instanceof Error ? err.message.slice(0, 80) : 'audit_failed';
    await publicAuditPool.query(
      "UPDATE public_audit.audits SET status = 'failed', failure_code = $2 WHERE id = $1",
      [audit.id, failureCode],
    );
  }

  return true;
}
