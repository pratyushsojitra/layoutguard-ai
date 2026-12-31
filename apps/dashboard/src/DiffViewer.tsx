import { useState, type FormEvent } from 'react';
import { humanizeRunFailureCode, type ApiClient, type CheckRunItem, type VisualDiffItem } from './api.js';
import { ButtonLoader, ScanRadarLoader } from './Loaders.js';

interface DiffViewerProps {
  api: ApiClient;
  workspaceId: string;
  runId: string;
  runStatus?: string | undefined;
  failureCode?: string | null | undefined;
  loading?: boolean | undefined;
  diffs: VisualDiffItem[];
  diagnostics?: CheckRunItem['diagnostics'] | undefined;
  onAddMaskSelector?: ((selector: string) => Promise<void>) | undefined;
}

export function DiffViewer({
  api,
  workspaceId,
  runId,
  runStatus,
  failureCode,
  loading = false,
  diffs,
  diagnostics,
  onAddMaskSelector,
}: DiffViewerProps) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [mode, setMode] = useState<'side' | 'slider' | 'diff'>('side');
  const [sliderPct, setSliderPct] = useState(50);
  const [maskInput, setMaskInput] = useState('');
  const [maskBusy, setMaskBusy] = useState(false);
  const [maskSaved, setMaskSaved] = useState<string | null>(null);

  async function handleMaskSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = maskInput.trim();
    if (!trimmed || !onAddMaskSelector) return;
    setMaskBusy(true);
    try {
      await onAddMaskSelector(trimmed);
      setMaskSaved(trimmed);
      setMaskInput('');
    } finally {
      setMaskBusy(false);
    }
  }

  if (loading) {
    return (
      <div style={{ marginTop: 18 }}>
        <ScanRadarLoader
          title="Loading visual comparison artifacts…"
          subtitle="Fetching baseline, current capture, and pixel difference mask."
          badgeText="DIFF"
        />
      </div>
    );
  }

  const hasDesktop = diffs.some((d) => d.viewport === 'desktop');
  const hasMobile = diffs.some((d) => d.viewport === 'mobile');
  const active = diffs.find((d) => d.viewport === viewport) ?? diffs[0];
  if (!active) {
    if (runStatus === 'queued' || runStatus === 'running') {
      return (
        <div style={{ marginTop: 18 }}>
          <ScanRadarLoader
            title="Scan in progress…"
            subtitle="Playwright is capturing Desktop & Mobile screenshots. This card updates automatically."
            badgeText={runStatus.toUpperCase()}
          />
        </div>
      );
    }
    return (
      <div className="card" style={{ marginTop: 16 }}>
        <div className={runStatus === 'failed' ? 'lg-alert danger' : ''} style={{ margin: 0 }}>
          {runStatus === 'failed'
            ? humanizeRunFailureCode(failureCode)
            : 'No diff screenshots were created for this run (initial baseline capture saved).'}
        </div>
      </div>
    );
  }

  const baseUrl = api.artifactUrl(workspaceId, runId, active.viewport, 'baseline');
  const curUrl = api.artifactUrl(workspaceId, runId, active.viewport, 'current');
  const diffUrl = api.artifactUrl(workspaceId, runId, active.viewport, 'diff');

  return (
    <div className="card" style={{ marginTop: 18 }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
        <div className="row">
          <button
            type="button"
            className={active.viewport === 'desktop' ? 'primary sm' : 'secondary sm'}
            disabled={!hasDesktop}
            onClick={() => setViewport('desktop')}
          >
            Desktop (1440×900){!hasDesktop ? ' — N/A' : ''}
          </button>
          <button
            type="button"
            className={active.viewport === 'mobile' ? 'primary sm' : 'secondary sm'}
            disabled={!hasMobile}
            onClick={() => setViewport('mobile')}
          >
            Mobile (390×844){!hasMobile ? ' — N/A' : ''}
          </button>
        </div>

        <div className="row">
          <button
            type="button"
            className={mode === 'side' ? 'sm' : 'secondary sm'}
            onClick={() => setMode('side')}
          >
            Side-by-Side
          </button>
          <button
            type="button"
            className={mode === 'slider' ? 'sm' : 'secondary sm'}
            onClick={() => setMode('slider')}
          >
            Split Slider
          </button>
          <button
            type="button"
            className={mode === 'diff' ? 'sm' : 'secondary sm'}
            onClick={() => setMode('diff')}
          >
            Pixel Diff Overlay
          </button>
        </div>
      </div>

      {mode === 'side' && (
        <div className="diff-grid">
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6, color: 'var(--ok)' }}>
              Approved Baseline
            </div>
            <img src={baseUrl} alt="Approved baseline screenshot" />
          </div>
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6, color: 'var(--text-secondary)' }}>
              Current Capture ({active.pixel_diff_pct}% pixel diff)
            </div>
            <img src={curUrl} alt="Current capture screenshot" />
          </div>
        </div>
      )}

      {mode === 'slider' && (
        <div>
          <div
            style={{
              position: 'relative',
              overflow: 'hidden',
              borderRadius: 8,
              border: '1px solid var(--border)',
              maxHeight: 520,
            }}
          >
            <img src={baseUrl} alt="Baseline" style={{ width: '100%', display: 'block' }} />
            <img
              src={curUrl}
              alt="Current"
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                clipPath: `inset(0 0 0 ${sliderPct}%)`,
              }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={sliderPct}
            onChange={(e) => setSliderPct(Number(e.target.value))}
            style={{ width: '100%', marginTop: 10, padding: 0, border: 'none' }}
          />
        </div>
      )}

      {mode === 'diff' && (
        <div className="diff-grid">
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>Pixel Difference Mask</div>
            <img src={diffUrl} alt="Pixel diff overlay" />
          </div>
        </div>
      )}

      <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
        <h4 style={{ margin: '0 0 10px' }}>AI Verdict &amp; Diagnostics</h4>
        {active.findings.length === 0 ? (
          <p style={{ color: 'var(--muted)', fontSize: 13.5, margin: 0 }}>
            Stage 1 deterministic gate passed — Vision AI skipped ($0 cost).
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            {active.findings.map((f, idx) => (
              <div
                key={idx}
                style={{
                  padding: 12,
                  borderRadius: 8,
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--border)',
                }}
              >
                <div className="row" style={{ marginBottom: 4 }}>
                  <span className={`badge ${f.severity === 'critical' || f.severity === 'high' ? 'danger' : 'indigo'}`}>
                    {f.severity.toUpperCase()}
                  </span>
                  <span className="badge">{f.category}</span>
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                    Confidence: {Math.round(f.confidence * 100)}%
                  </span>
                </div>
                <div style={{ fontSize: 14, fontWeight: 500 }}>{f.humanSummary}</div>
                {f.suggestedFix && (
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>
                    Suggested fix: {f.suggestedFix}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {diagnostics &&
          (diagnostics.loadTimeMs ||
            (diagnostics.consoleErrors?.length ?? 0) > 0 ||
            (diagnostics.networkFailures?.length ?? 0) > 0 ||
            (diagnostics.missingSelectors?.length ?? 0) > 0) && (
            <div
              style={{
                marginTop: 12,
                padding: 12,
                borderRadius: 8,
                background: 'var(--bg-subtle)',
                border: '1px solid var(--border)',
                fontSize: 12.5,
              }}
            >
              <strong>Runtime Root-Cause Signals</strong>
              <div style={{ color: 'var(--muted)', marginTop: 4 }}>
                {diagnostics.loadTimeMs ? `Load time: ${diagnostics.loadTimeMs}ms • ` : ''}
                Console errors: {diagnostics.consoleErrors?.length ?? 0} • Network &gt;=500:{' '}
                {diagnostics.networkFailures?.length ?? 0} • Missing critical selectors:{' '}
                {diagnostics.missingSelectors?.length ?? 0}
              </div>
              {diagnostics.networkFailures?.slice(0, 3).map((nf, i) => (
                <div key={i} style={{ color: 'var(--danger)', marginTop: 4 }}>
                  Network: {nf}
                </div>
              ))}
              {diagnostics.consoleErrors?.slice(0, 3).map((ce, i) => (
                <div key={i} style={{ color: 'var(--danger)', marginTop: 4 }}>
                  Console: {ce}
                </div>
              ))}
            </div>
          )}

        {onAddMaskSelector && (
          <form
            onSubmit={(e) => void handleMaskSubmit(e)}
            className="row"
            style={{ marginTop: 12, gap: 8, alignItems: 'center' }}
          >
            <input
              type="text"
              placeholder="Ignore noisy CSS selector (e.g. .cookie-banner)"
              value={maskInput}
              onChange={(e) => setMaskInput(e.target.value)}
              style={{ flex: 1, minWidth: 220 }}
            />
            <button type="submit" className="secondary sm" disabled={maskBusy}>
              <ButtonLoader loading={maskBusy} loadingLabel="Saving…">
                + Mask Noise Selector
              </ButtonLoader>
            </button>
            {maskSaved && (
              <span style={{ fontSize: 12, color: 'var(--ok)' }}>Masked {maskSaved} for future runs</span>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
