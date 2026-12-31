import { useEffect, useState, type FormEvent } from 'react';
import type { ApiClient } from './api.js';
import type { LegalRoutePath } from './LegalPages.js';

interface PublicAuditIssue {
  viewport: 'desktop' | 'mobile';
  code: string;
  severity: 'critical' | 'high' | 'medium';
  message: string;
}

interface PublicAuditSummary {
  healthScore: number;
  desktopLoadMs: number;
  mobileLoadMs: number;
  consoleErrorsCount: number;
  networkFailuresCount: number;
  consoleErrors: string[];
  networkFailures: string[];
  layoutIssues?: PublicAuditIssue[];
  previews?: {
    desktop?: string;
    mobile?: string;
  };
}

interface PublicAuditResult {
  status: 'queued' | 'running' | 'completed' | 'failed';
  summary: PublicAuditSummary | null;
  failure_code: string | null;
}

interface LandingPageProps {
  api: ApiClient;
  onOpenAuth: (mode: 'login' | 'signup') => void;
  onOpenLegal?: ((path: LegalRoutePath) => void) | undefined;
  onDemoLogin?: (() => void) | undefined;
  demoBusy?: boolean | undefined;
  demoError?: string | null | undefined;
  serverWaking?: boolean | undefined;
}

export function LandingPage({
  api,
  onOpenAuth,
  onOpenLegal,
  onDemoLogin,
  demoBusy = false,
  demoError = null,
  serverWaking = false,
}: LandingPageProps) {
  const [auditUrl, setAuditUrl] = useState('');
  const [auditToken, setAuditToken] = useState<string | null>(null);
  const [auditResult, setAuditResult] = useState<PublicAuditResult | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditSubmitting, setAuditSubmitting] = useState(false);
  const [sliderPct, setSliderPct] = useState(52);

  useEffect(() => {
    if (!auditToken) return;
    let cancelled = false;
    let attempts = 0;

    const timer = setInterval(() => {
      attempts += 1;
      if (attempts > 30) {
        clearInterval(timer);
        return;
      }
      void api
        .request<PublicAuditResult>(`/v1/public-audits/${auditToken}`)
        .then((res) => {
          if (cancelled) return;
          setAuditResult(res);
          if (res.status === 'completed' || res.status === 'failed') {
            clearInterval(timer);
          }
        })
        .catch(() => {
          // Keep polling silently until timeout
        });
    }, 2000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, auditToken]);

  async function handlePublicAudit(e: FormEvent) {
    e.preventDefault();
    setAuditError(null);
    setAuditToken(null);
    setAuditResult(null);
    setAuditSubmitting(true);
    try {
      const res = await api.request<{ auditToken: string; status: string }>('/v1/public-audits', {
        method: 'POST',
        body: JSON.stringify({ url: auditUrl }),
      });
      setAuditToken(res.auditToken);
      setAuditResult({ status: 'queued', summary: null, failure_code: null });
    } catch (err: unknown) {
      setAuditError(err instanceof Error ? err.message : 'Unable to queue audit');
    } finally {
      setAuditSubmitting(false);
    }
  }

  return (
    <div>
      <header className="navbar">
        <div className="navbar-inner">
          <a href="/" className="brand">
            <span className="brand-mark">LG</span>
            <span>LayoutGuard AI</span>
          </a>
          <nav className="nav-links" aria-label="Main navigation">
            <a href="#features">Features</a>
            <a href="#workflow">How it works</a>
            <a href="#pricing">Pricing</a>
            <a href="#faq">FAQ</a>
            {onDemoLogin && (
              <button
                type="button"
                className="secondary sm"
                disabled={demoBusy}
                onClick={onDemoLogin}
              >
                {demoBusy ? 'Opening Demo…' : 'Live Demo'}
              </button>
            )}
            <button type="button" className="secondary sm" onClick={() => onOpenAuth('login')}>
              Sign in
            </button>
            <button type="button" className="sm" onClick={() => onOpenAuth('signup')}>
              Start for free
            </button>
          </nav>
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="container hero-grid">
            <div>
              <div className="pill">Visual QA &amp; Layout Regression Monitoring</div>
              <h1>
                Ship confidently. Catch <span className="hero-accent">broken layouts</span> before your clients do.
              </h1>
              <p className="hero-sub">
                Uptime checks return <strong>200 OK</strong> even when CSS breaks, mobile menus overlap, or checkout
                buttons vanish. <strong>LayoutGuard AI</strong> (Layout Guard AI) runs isolated Desktop &amp; Mobile
                Playwright checks and filters dynamic noise with semantic Vision AI.
              </p>

              <form className="audit-bar" onSubmit={(e) => void handlePublicAudit(e)}>
                <input
                  id="public-audit-url"
                  name="url"
                  type="url"
                  placeholder="https://your-client-site.com"
                  value={auditUrl}
                  onChange={(e) => setAuditUrl(e.target.value)}
                  required
                  aria-label="Website URL for instant visual audit"
                />
                <button type="submit" className="primary" disabled={auditSubmitting}>
                  {auditSubmitting ? 'Queuing…' : 'Run Free Audit'}
                </button>
                {onDemoLogin && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={demoBusy}
                    onClick={onDemoLogin}
                  >
                    {demoBusy ? 'Opening Live Demo…' : '1-Click Live Demo'}
                  </button>
                )}
              </form>
              {serverWaking && (
                <div style={{ fontSize: 12.5, color: 'var(--accent)', margin: '6px 0' }}>
                  Connecting to backend server (free tier wakes from sleep in ~15–30s)…
                </div>
              )}
              {demoError && <p className="error">{demoError}</p>}
              {auditResult && (
                <div
                  className="card"
                  style={{ margin: '10px 0 12px', padding: 14, background: 'var(--surface)' }}
                >
                  {auditResult.status === 'queued' || auditResult.status === 'running' ? (
                    <div style={{ fontSize: 13.5, color: 'var(--text-secondary)' }}>
                      Running isolated Desktop &amp; Mobile Playwright audit (status: <strong>{auditResult.status}</strong>)…
                    </div>
                  ) : auditResult.status === 'failed' ? (
                    <div className="error" style={{ margin: 0 }}>
                      Audit could not complete: {auditResult.failure_code ?? 'target_unreachable'}
                    </div>
                  ) : auditResult.summary ? (
                    <div>
                      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                        <strong style={{ fontSize: 14 }}>Instant Health Score: {auditResult.summary.healthScore}/100</strong>
                        <span
                          className={`badge ${auditResult.summary.healthScore >= 85 ? 'ok' : 'danger'}`}
                        >
                          {auditResult.summary.healthScore >= 85 ? 'Healthy' : 'Issues Found'}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--muted)', marginBottom: 10 }}>
                        Desktop: {auditResult.summary.desktopLoadMs}ms • Mobile: {auditResult.summary.mobileLoadMs}ms •
                        Console Errors: {auditResult.summary.consoleErrorsCount} • Broken Assets:{' '}
                        {auditResult.summary.networkFailuresCount}
                      </div>
                      {(auditResult.summary.layoutIssues?.length ?? 0) > 0 && (
                        <div style={{ display: 'grid', gap: 6, marginBottom: 10 }}>
                          {auditResult.summary.layoutIssues?.map((issue, idx) => (
                            <div
                              key={idx}
                              style={{
                                fontSize: 12.5,
                                padding: '6px 8px',
                                borderRadius: 6,
                                background: '#fef2f2',
                                border: '1px solid #fecaca',
                                color: '#991b1b',
                              }}
                            >
                              <strong>
                                [{issue.viewport.toUpperCase()} • {issue.severity.toUpperCase()}]
                              </strong>{' '}
                              {issue.message}
                            </div>
                          ))}
                        </div>
                      )}
                      {(auditResult.summary.previews?.desktop || auditResult.summary.previews?.mobile) && (
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '2fr 1fr',
                            gap: 10,
                            marginBottom: 12,
                            alignItems: 'start',
                          }}
                        >
                          {auditResult.summary.previews.desktop && auditToken && (
                            <div>
                              <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>
                                Desktop (1440×900)
                              </div>
                              <img
                                src={
                                  auditResult.summary.previews.desktop.startsWith('data:')
                                    ? auditResult.summary.previews.desktop
                                    : api.publicAuditPreviewUrl(auditToken, 'desktop')
                                }
                                alt="Live desktop capture"
                                style={{
                                  width: '100%',
                                  borderRadius: 6,
                                  border: '1px solid var(--border)',
                                }}
                              />
                            </div>
                          )}
                          {auditResult.summary.previews.mobile && auditToken && (
                            <div>
                              <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>
                                Mobile (390×844)
                              </div>
                              <img
                                src={
                                  auditResult.summary.previews.mobile.startsWith('data:')
                                    ? auditResult.summary.previews.mobile
                                    : api.publicAuditPreviewUrl(auditToken, 'mobile')
                                }
                                alt="Live mobile capture"
                                style={{
                                  width: '100%',
                                  borderRadius: 6,
                                  border: '1px solid var(--border)',
                                }}
                              />
                            </div>
                          )}
                        </div>
                      )}
                      <button type="button" className="primary sm" onClick={() => onOpenAuth('signup')}>
                        Monitor This Site Daily — Start Free
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
              {auditError && <p className="error">{auditError}</p>}
              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                No credit card required • Desktop (1440×900) + Mobile (390×844) • SSRF-isolated sandbox
              </div>
            </div>

            {/* Argos-style Interactive Visual Diff Preview */}
            <div className="demo-window">
              <div className="demo-topbar">
                <div className="demo-dots">
                  <span />
                  <span />
                  <span />
                </div>
                <span>checkout-mobile • diff 4.2% • Vision AI: High</span>
                <span className="badge danger">Regression</span>
              </div>
              <div className="demo-stage">
                <div className="split-box">
                  {/* Baseline */}
                  <div className="split-layer split-before">
                    <div className="mock-nav">
                      <span>Acme Store</span>
                      <span style={{ color: 'var(--ok)' }}>Baseline ✓</span>
                    </div>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>Pro Agency Plan — $99/mo</div>
                      <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 10 }}>
                        Automated daily visual QA for 40 client URLs.
                      </div>
                      <span className="mock-cta" style={{ background: '#4f46e5', color: '#fff' }}>
                        Complete Checkout
                      </span>
                    </div>
                  </div>

                  {/* Broken Current */}
                  <div
                    className="split-layer split-after"
                    style={{ clipPath: `inset(0 0 0 ${sliderPct}%)` }}
                  >
                    <div className="mock-nav">
                      <span>Acme Store</span>
                      <span style={{ color: 'var(--danger)' }}>After Deploy ✕</span>
                    </div>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4, color: 'var(--danger)' }}>
                        Pro Agency Plan — $99/mo (Header overlap!)
                      </div>
                      <div style={{ fontSize: 12, color: '#7f1d1d', marginBottom: 10 }}>
                        CTA clipped below fold • Console: TypeError in cart.js
                      </div>
                      <span className="mock-cta" style={{ background: '#fecaca', color: '#991b1b' }}>
                        [Button Clipped]
                      </span>
                    </div>
                  </div>
                </div>

                <div className="row" style={{ marginTop: 12, justifyContent: 'space-between' }}>
                  <label style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 8, flex: 1 }}>
                    <span>Compare slider</span>
                    <input
                      type="range"
                      min={10}
                      max={90}
                      value={sliderPct}
                      onChange={(e) => setSliderPct(Number(e.target.value))}
                      style={{ flex: 1, padding: 0, border: 'none' }}
                    />
                  </label>
                  <span className="badge indigo">AI: Header overlap + missing CTA</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="logo-strip">
          <div className="container logo-strip-inner">
            <span>BUILT FOR:</span>
            <span>WordPress Care Agencies</span>
            <span>Webflow Studios</span>
            <span>Shopify Plus Teams</span>
            <span>SaaS CI/CD Pipelines</span>
          </div>
        </div>

        <section id="features" className="section">
          <div className="container">
            <div className="section-header">
              <h2>Everything you need to replace manual post-update QA</h2>
              <p>Catch visual, structural, and console regressions across every client domain in one place.</p>
            </div>
            <div className="grid-3">
              <article className="card">
                <span className="badge ok">Stage 1 • $0 Cost</span>
                <h3>Deterministic Pixel &amp; DOM Gate</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Unchanged pages are verified by perceptual pixel diff, DOM structure hash, and console/5xx error
                  checks—skipping Vision AI completely when nothing changed.
                </p>
              </article>
              <article className="card">
                <span className="badge indigo">Stage 2 • Semantic AI</span>
                <h3>Ignore Dynamic Banners &amp; Noise</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Mask volatile selectors and let Vision AI separate rotating hero slides from real layout breaks.
                  Critical console or asset failures can never be suppressed.
                </p>
              </article>
              <article className="card">
                <span className="badge">Agency Ready</span>
                <h3>Shareable Client QA Reports</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Generate a clean, read-only reliability report link for any client project—proving every monthly
                  update and deploy passed visual inspection.
                </p>
              </article>
            </div>
          </div>
        </section>

        <section id="workflow" className="section section-subtle">
          <div className="container">
            <div className="section-header">
              <h2>From baseline to incident resolution in seconds</h2>
              <p>Designed around human-approved baselines—no silent auto-approvals.</p>
            </div>
            <div className="grid-3">
              <div className="card">
                <strong>1. Capture Approved Baseline</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Add client URLs and capture deterministic Desktop (1440×900) and Mobile (390×844) baselines.
                </p>
              </div>
              <div className="card">
                <strong>2. Trigger on Schedule or Deploy</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Run daily checks automatically or trigger from WordPress, Webflow, or GitHub Actions webhooks.
                </p>
              </div>
              <div className="card">
                <strong>3. Review Diff &amp; Alert via Slack/Email</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Inspect side-by-side or slider diffs with AI summaries, then mark fixed or approve the new baseline.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="pricing" className="section">
          <div className="container">
            <div className="section-header">
              <h2>Simple, transparent B2B pricing</h2>
              <p>Protect client retainers for less than one hour of manual QA per month.</p>
            </div>
            <div className="grid-3">
              <div className="card">
                <strong>Solo</strong>
                <div className="price">
                  $29<span>/month</span>
                </div>
                <ul className="feature-list">
                  <li>✓ 15 monitored URLs (Starter Free: 3 URLs, 7-day retention)</li>
                  <li>✓ Hourly Desktop + Mobile checks</li>
                  <li>✓ 500 Vision AI analyses / month</li>
                  <li>✓ Email, Slack &amp; 90-day retention</li>
                </ul>
                <button type="button" className="secondary" style={{ width: '100%' }} onClick={() => onOpenAuth('signup')}>
                  Get Started with Solo
                </button>
              </div>

              <div className="card highlight">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>Agency</strong>
                  <span className="badge indigo">Most Popular</span>
                </div>
                <div className="price">
                  $69<span>/month</span>
                </div>
                <ul className="feature-list">
                  <li>✓ 50 monitored URLs • 15-min check frequency</li>
                  <li>✓ White-label printable client QA reports</li>
                  <li>✓ Sitemap bulk import + 2,000 AI analyses</li>
                  <li>✓ Deploy webhooks, team RBAC &amp; 90-day retention</li>
                </ul>
                <button type="button" className="primary" style={{ width: '100%' }} onClick={() => onOpenAuth('signup')}>
                  Get Started with Agency
                </button>
              </div>

              <div className="card">
                <strong>Team</strong>
                <div className="price">
                  $129<span>/month</span>
                </div>
                <ul className="feature-list">
                  <li>✓ 150 monitored URLs • 5-min check frequency</li>
                  <li>✓ Priority scheduled + CI/CD checks</li>
                  <li>✓ 6,000 Vision AI analyses / month</li>
                  <li>✓ 90-day incident &amp; artifact retention</li>
                </ul>
                <button type="button" className="secondary" style={{ width: '100%' }} onClick={() => onOpenAuth('signup')}>
                  Get Started with Team
                </button>
              </div>
            </div>
          </div>
        </section>

        <section id="faq" className="section section-subtle">
          <div className="container">
            <div className="section-header">
              <h2>Frequently Asked Questions</h2>
            </div>
            <div className="grid-3">
              <div className="card">
                <strong>How is this different from UptimeRobot?</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Uptime monitors only verify HTTP 200. LayoutGuard AI renders your page in Chromium to catch CSS
                  breakage, overlapping navbars, and JavaScript console errors.
                </p>
              </div>
              <div className="card">
                <strong>How do you prevent false alarms?</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Mask volatile CSS selectors per page, and let Stage 2 Vision AI filter dynamic hero banners while
                  never suppressing real console or 5xx asset failures.
                </p>
              </div>
              <div className="card">
                <strong>Is my workspace data isolated?</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Yes. Every tenant query runs under PostgreSQL Row-Level Security (RLS) and browser checks execute in
                  ephemeral, SSRF-isolated contexts.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="container footer">
        <span>© {new Date().getFullYear()} LayoutGuard AI — Automated Visual QA &amp; Layout Monitoring</span>
        <nav aria-label="Footer legal links" style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          {(
            [
              ['/terms', 'Terms'],
              ['/privacy', 'Privacy'],
              ['/refund-policy', 'Refund Policy'],
              ['/contact', 'Contact'],
            ] as const
          ).map(([href, label]) => (
            <a
              key={href}
              href={href}
              style={{ color: 'var(--muted)', textDecoration: 'none' }}
              onClick={(e) => {
                if (onOpenLegal) {
                  e.preventDefault();
                  onOpenLegal(href);
                }
              }}
            >
              {label}
            </a>
          ))}
        </nav>
      </footer>
    </div>
  );
}
