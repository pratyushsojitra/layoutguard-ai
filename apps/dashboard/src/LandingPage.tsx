import { useEffect, useState, type FormEvent } from 'react';
import type { ApiClient } from './api.js';
import type { LegalRoutePath } from './LegalPages.js';
import { ButtonLoader, ScanRadarLoader } from './Loaders.js';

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
  theme?: 'dark' | 'light' | undefined;
  onToggleTheme?: (() => void) | undefined;
}

export function LandingPage({
  api,
  onOpenAuth,
  onOpenLegal,
  onDemoLogin,
  demoBusy = false,
  demoError = null,
  serverWaking = false,
  theme = 'dark',
  onToggleTheme,
}: LandingPageProps) {
  const [auditUrl, setAuditUrl] = useState('');
  const [auditToken, setAuditToken] = useState<string | null>(null);
  const [auditResult, setAuditResult] = useState<PublicAuditResult | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditSubmitting, setAuditSubmitting] = useState(false);
  const [sliderPct, setSliderPct] = useState(50);

  useEffect(() => {
    if (!auditToken) return;
    let cancelled = false;
    let attempts = 0;

    const timer = setInterval(() => {
      attempts += 1;
      if (attempts > 30) {
        clearInterval(timer);
        if (!cancelled) {
          setAuditError('The audit took longer than expected. Please retry or open the Live Demo.');
          setAuditResult(null);
        }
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
          // Keep polling silently while worker completes Chromium capture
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
      setAuditError(
        err instanceof Error ? err.message : 'Unable to start the free visual audit. Please check the URL.',
      );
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
            {onToggleTheme && (
              <button
                type="button"
                className="lg-theme-toggle"
                onClick={onToggleTheme}
                aria-label="Toggle color theme"
              >
                {theme === 'dark' ? '☀️ White' : '🌙 Dark'}
              </button>
            )}
            {onDemoLogin && (
              <button type="button" className="secondary sm" disabled={demoBusy} onClick={onDemoLogin}>
                <ButtonLoader loading={demoBusy} loadingLabel="Opening Demo…">
                  Live Demo
                </ButtonLoader>
              </button>
            )}
            <button type="button" className="secondary sm" onClick={() => onOpenAuth('login')}>
              Sign in
            </button>
            <button type="button" className="primary sm" onClick={() => onOpenAuth('signup')}>
              Start free
            </button>
          </nav>
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="container hero-grid">
            <div>
              <div className="pill">
                <span className="lg-live-dot" aria-hidden="true" />
                <span>Visual QA &amp; Layout Regression Monitoring</span>
              </div>
              <h1>
                Ship fast. Catch <span className="hero-accent">broken layouts</span> before clients ever see them.
              </h1>
              <p className="hero-sub">
                Uptime tools say <strong>200 OK</strong> even when CSS breaks, mobile menus overlap, or checkout CTAs
                disappear. <strong>LayoutGuard AI</strong> (Layout Guard AI) runs isolated Desktop &amp; Mobile Chromium
                checks and filters dynamic noise with schema-validated Vision AI.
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
                  <ButtonLoader loading={auditSubmitting} loadingLabel="Queuing…">
                    Run Free Audit
                  </ButtonLoader>
                </button>
              </form>

              <div className="row" style={{ gap: 10, marginBottom: 10 }}>
                <button
                  type="button"
                  className="secondary sm"
                  onClick={() => setAuditUrl('https://example.com')}
                >
                  Try sample: example.com
                </button>
                {onDemoLogin && (
                  <button type="button" className="secondary sm" disabled={demoBusy} onClick={onDemoLogin}>
                    <ButtonLoader loading={demoBusy} loadingLabel="Signing into Demo…">
                      ⚡ Open 1-Click Live Demo Workspace
                    </ButtonLoader>
                  </button>
                )}
              </div>

              {serverWaking && (
                <ScanRadarLoader
                  title="Waking demo backend server…"
                  subtitle="Free tier spins up in ~15–30 seconds on first visit. Hang tight."
                  badgeText="WARMING UP"
                />
              )}

              {auditResult &&
                (auditResult.status === 'queued' || auditResult.status === 'running' ? (
                  <ScanRadarLoader
                    title={
                      auditResult.status === 'queued'
                        ? 'Dispatching isolated Chromium worker…'
                        : 'Capturing Desktop (1440×900) + Mobile (390×844)…'
                    }
                    subtitle="Checking CSS overflow, broken images, clipped CTAs, console errors, and 5xx assets."
                    badgeText={auditResult.status.toUpperCase()}
                  />
                ) : (
                  <div className="card" style={{ margin: '12px 0', padding: 16 }}>
                    {auditResult.status === 'failed' ? (
                      <div className="lg-alert danger">
                        <strong>Audit failed:</strong>{' '}
                        {auditResult.failure_code === 'target_blocked'
                          ? 'This URL points to a blocked or private network address.'
                          : 'Could not render this target URL (timed out or blocked). Verify the site is publicly accessible.'}
                      </div>
                    ) : auditResult.summary ? (
                      <div>
                        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                          <strong style={{ fontSize: 15 }}>
                            Instant Health Score: {auditResult.summary.healthScore}/100
                          </strong>
                          <span className={`badge ${auditResult.summary.healthScore >= 85 ? 'ok' : 'danger'}`}>
                            {auditResult.summary.healthScore >= 85 ? 'Healthy' : 'Issues Found'}
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)', marginBottom: 10 }}>
                          Desktop: {auditResult.summary.desktopLoadMs}ms • Mobile: {auditResult.summary.mobileLoadMs}ms
                          • Console Errors: {auditResult.summary.consoleErrorsCount} • Broken Assets:{' '}
                          {auditResult.summary.networkFailuresCount}
                        </div>
                        {(auditResult.summary.layoutIssues?.length ?? 0) > 0 && (
                          <div style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
                            {auditResult.summary.layoutIssues?.map((issue, idx) => (
                              <div key={idx} className="lg-alert danger" style={{ padding: '8px 10px', fontSize: 12.5 }}>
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
                                  style={{ width: '100%', borderRadius: 8, border: '1px solid var(--border)' }}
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
                                  style={{ width: '100%', borderRadius: 8, border: '1px solid var(--border)' }}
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
                ))}

              {auditError && <div className="lg-alert danger" style={{ margin: '10px 0' }}>{auditError}</div>}
              {demoError && <div className="lg-alert danger" style={{ margin: '10px 0' }}>{demoError}</div>}

              <div className="hero-metrics">
                <div className="hero-metric-pill">
                  <strong>100% (30/30)</strong>
                  <span>Benchmark regression catch rate</span>
                </div>
                <div className="hero-metric-pill">
                  <strong>0% Noise</strong>
                  <span>False positives on dynamic sites</span>
                </div>
                <div className="hero-metric-pill">
                  <strong>2 Viewports</strong>
                  <span>Desktop 1440px + Mobile 390px</span>
                </div>
              </div>
            </div>

            {/* Interactive Visual Diff Showcase */}
            <div className="demo-window">
              <div className="demo-topbar">
                <div className="demo-dots">
                  <span />
                  <span />
                  <span />
                </div>
                <span>checkout-mobile • pixel diff 4.2%</span>
                <span className="badge danger">Regression</span>
              </div>
              <div className="demo-stage">
                <div className="split-box">
                  <div className="split-scanline" aria-hidden="true" />
                  <div className="split-divider" style={{ left: `${sliderPct}%` }} aria-hidden="true">
                    <span className="split-handle">↔</span>
                  </div>
                  <div className="split-layer split-before" style={{ clipPath: `inset(0 ${100 - sliderPct}% 0 0)` }}>
                    <div className="mock-nav">
                      <span>Acme Storefront</span>
                      <span style={{ color: 'var(--ok)' }}>Baseline ✓</span>
                    </div>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>Pro Plan Checkout — $49/mo</div>
                      <div style={{ fontSize: 12.5, color: 'var(--muted)', marginBottom: 12 }}>
                        Desktop &amp; Mobile layouts verified. Zero console errors.
                      </div>
                      <span className="mock-cta" style={{ background: '#4f46e5', color: '#fff' }}>
                        Complete Checkout
                      </span>
                    </div>
                  </div>

                  <div className="split-layer split-after" style={{ clipPath: `inset(0 0 0 ${sliderPct}%)` }}>
                    <div className="mock-nav">
                      <span>Acme Storefront</span>
                      <span style={{ color: 'var(--danger)' }}>After Deploy ✕</span>
                    </div>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4, color: 'var(--danger)' }}>
                        Pro Plan Checkout (CTA Clipped!)
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--danger)', marginBottom: 12 }}>
                        Horizontal overflow detected • 500 GET /cart.js
                      </div>
                      <span className="mock-cta" style={{ background: 'var(--danger-bg)', color: 'var(--danger)', border: '1px solid var(--danger-border)' }}>
                        [Button Off-Screen]
                      </span>
                    </div>
                  </div>
                </div>

                <div className="row" style={{ marginTop: 14, justifyContent: 'space-between' }}>
                  <label
                    style={{
                      fontSize: 12,
                      color: 'var(--muted)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      flex: 1,
                    }}
                  >
                    <span>Drag diff slider</span>
                    <input
                      type="range"
                      min={10}
                      max={90}
                      value={sliderPct}
                      onChange={(e) => setSliderPct(Number(e.target.value))}
                      style={{ flex: 1, padding: 0, border: 'none' }}
                    />
                  </label>
                  <span className="badge indigo">AI: Clipped CTA + 500 JS error</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="logo-strip">
          <div className="container logo-strip-inner">
            <span>DESIGNED FOR:</span>
            <span>WordPress &amp; WooCommerce Agencies</span>
            <span>Webflow Studios</span>
            <span>Shopify Plus Teams</span>
            <span>SaaS CI/CD Pipelines</span>
          </div>
        </div>

        <section id="features" className="section">
          <div className="container">
            <div className="section-header">
              <h2>Enterprise-grade visual QA without noisy false alerts</h2>
              <p>Catch layout shifts, clipped CTAs, broken images, and JS errors across every client URL.</p>
            </div>
            <div className="grid-3">
              <article className="card interactive">
                <span className="badge ok">Stage 1 • $0 AI Cost</span>
                <h3>Deterministic Pixel &amp; DOM Gate</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Clean pages pass via perceptual pixel diff, structural DOM hash, overflow checks, and console/5xx
                  asset tracking—skipping Vision AI completely when unchanged.
                </p>
              </article>
              <article className="card interactive">
                <span className="badge indigo">Stage 2 • Strict JSON AI</span>
                <h3>Ignore Dynamic Noise Safely</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Mask rotating banners and let schema-validated Vision AI ignore harmless clock/KPI updates—while never
                  suppressing broken assets or clipped CTAs.
                </p>
              </article>
              <article className="card interactive">
                <span className="badge">Client Proof</span>
                <h3>Shareable Agency QA Reports</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Generate a clean read-only reliability URL for clients proving every plugin update and production
                  deploy passed visual inspection.
                </p>
              </article>
            </div>
          </div>
        </section>

        <section id="workflow" className="section section-subtle">
          <div className="container">
            <div className="section-header">
              <h2>Baseline to Slack alert in 3 simple steps</h2>
              <p>Explicit human-approved baselines ensure regressions are never silently accepted.</p>
            </div>
            <div className="grid-3">
              <div className="card">
                <strong>1. Capture Approved Baseline</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Paste any URL or import your XML sitemap to capture Desktop (1440×900) and Mobile (390×844)
                  baselines.
                </p>
              </div>
              <div className="card">
                <strong>2. Trigger on Schedule or Deploy</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Monitor automatically on cron schedules or trigger instantly via GitHub Actions, Vercel, or Webflow
                  webhooks.
                </p>
              </div>
              <div className="card">
                <strong>3. Inspect Side-by-Side Diff</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                  Review visual diff overlays, AI fix suggestions, and root-cause runtime errors—then mark fixed or
                  approve baseline.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="pricing" className="section">
          <div className="container">
            <div className="section-header">
              <h2>Simple pricing that scales with your client list</h2>
              <p>Start free with full SSRF isolation and Playwright Desktop + Mobile checks.</p>
            </div>
            <div className="grid-4">
              <div className="card">
                <strong>Starter</strong>
                <div className="price">
                  $0<span>/month</span>
                </div>
                <ul className="feature-list">
                  <li>✓ 3 monitored URLs • Daily checks</li>
                  <li>✓ Desktop + Mobile screenshots</li>
                  <li>✓ 100 Vision AI checks / month</li>
                  <li>✓ 7-day artifact retention</li>
                </ul>
                <button type="button" className="secondary" style={{ width: '100%' }} onClick={() => onOpenAuth('signup')}>
                  Start Free
                </button>
              </div>

              <div className="card">
                <strong>Solo</strong>
                <div className="price">
                  $29<span>/month</span>
                </div>
                <ul className="feature-list">
                  <li>✓ 15 monitored URLs • 6h checks</li>
                  <li>✓ Slack &amp; Email alert channels</li>
                  <li>✓ 500 Vision AI checks / month</li>
                  <li>✓ 90-day incident retention</li>
                </ul>
                <button type="button" className="secondary" style={{ width: '100%' }} onClick={() => onOpenAuth('signup')}>
                  Choose Solo
                </button>
              </div>

              <div className="card highlight">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>Agency</strong>
                  <span className="badge indigo">Popular</span>
                </div>
                <div className="price">
                  $59<span>/month</span>
                </div>
                <ul className="feature-list">
                  <li>✓ 60 monitored URLs • Hourly checks</li>
                  <li>✓ Shareable read-only QA reports</li>
                  <li>✓ 2,000 Vision AI checks / month</li>
                  <li>✓ CI/CD deploy webhooks + GST billing</li>
                </ul>
                <button type="button" className="primary" style={{ width: '100%' }} onClick={() => onOpenAuth('signup')}>
                  Start with Agency
                </button>
              </div>

              <div className="card">
                <strong>Team</strong>
                <div className="price">
                  $129<span>/month</span>
                </div>
                <ul className="feature-list">
                  <li>✓ 150 monitored URLs • 5-min checks</li>
                  <li>✓ Priority scheduled + CI/CD queue</li>
                  <li>✓ 6,000 Vision AI checks / month</li>
                  <li>✓ 90-day audit &amp; artifact retention</li>
                </ul>
                <button type="button" className="secondary" style={{ width: '100%' }} onClick={() => onOpenAuth('signup')}>
                  Choose Team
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
                  breakage, overlapping navbars, clipped CTAs, and JavaScript console errors.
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
        <nav aria-label="Footer legal links" style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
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
              style={{ color: 'var(--muted)' }}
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
