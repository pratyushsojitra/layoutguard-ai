import { useEffect, useState, type FormEvent } from 'react';
import type { ApiClient } from './api.js';
import {
  ArrowRightIcon,
  BrandLogoMark,
  CheckIcon,
  FileReportIcon,
  LayersIcon,
  MoonIcon,
  PlayIcon,
  ShieldCheckIcon,
  SparklesIcon,
  SunIcon,
} from './Icons.js';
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
            <span className="brand-mark">
              <BrandLogoMark />
            </span>
            <span>LayoutGuard</span>
          </a>

          <nav className="nav-center" aria-label="Main navigation">
            <a href="#features">Product</a>
            <a href="#workflow">Workflow</a>
            <a href="#pricing">Pricing</a>
            <a href="#faq">FAQ</a>
          </nav>

          <div className="nav-actions">
            {onToggleTheme && (
              <button
                type="button"
                className="lg-theme-toggle"
                onClick={onToggleTheme}
                aria-label="Toggle color theme"
                title={theme === 'dark' ? 'Switch to Crisp White' : 'Switch to Obsidian Dark'}
              >
                {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
              </button>
            )}
            {onDemoLogin && (
              <button type="button" className="ghost sm nav-demo-btn" disabled={demoBusy} onClick={onDemoLogin}>
                <ButtonLoader loading={demoBusy} loadingLabel="Opening…">
                  <PlayIcon />
                  <span>Live Demo</span>
                </ButtonLoader>
              </button>
            )}
            <button type="button" className="ghost sm" onClick={() => onOpenAuth('login')}>
              Sign in
            </button>
            <button type="button" className="contrast sm" onClick={() => onOpenAuth('signup')}>
              <span>Start free</span>
              <ArrowRightIcon />
            </button>
          </div>
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="container hero-grid">
            <div>
              <div className="pill">
                <span className="lg-live-dot" aria-hidden="true" />
                <span>Automated Visual QA • Desktop &amp; Mobile</span>
              </div>
              <h1>
                Catch <span className="hero-accent">broken layouts, hidden buttons &amp; JS errors</span> automatically.
              </h1>
              <p className="hero-sub">
                Paste any website URL. <strong>LayoutGuard</strong> opens it in a real Desktop &amp; Mobile browser,
                ignores harmless banners, and alerts you on Slack or Email only when real visual bugs break your page.
              </p>

              <form className="audit-bar" onSubmit={(e) => void handlePublicAudit(e)}>
                <input
                  id="public-audit-url"
                  name="url"
                  type="url"
                  autoComplete="url"
                  placeholder="https://your-client-site.com"
                  value={auditUrl}
                  onChange={(e) => setAuditUrl(e.target.value)}
                  required
                  aria-label="Website URL for instant visual audit"
                />
                <button type="button" className="sample-chip" onClick={() => setAuditUrl('https://example.com')}>
                  example.com
                </button>
                <button type="submit" className="primary" disabled={auditSubmitting}>
                  <ButtonLoader loading={auditSubmitting} loadingLabel="Queuing…">
                    Run Free Audit
                  </ButtonLoader>
                </button>
              </form>

              <div className="row" style={{ gap: 10 }}>
                {onDemoLogin && (
                  <button type="button" className="secondary sm" disabled={demoBusy} onClick={onDemoLogin}>
                    <ButtonLoader loading={demoBusy} loadingLabel="Opening Workspace…">
                      <PlayIcon />
                      <span>Open Interactive Demo Workspace</span>
                    </ButtonLoader>
                  </button>
                )}
                <button type="button" className="ghost sm" onClick={() => onOpenAuth('signup')}>
                  <span>View Agency Plan</span>
                  <ArrowRightIcon />
                </button>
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
                  <div className="card" style={{ margin: '14px 0', padding: 18 }}>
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

              {auditError && (
                <div className="lg-alert danger" style={{ margin: '12px 0' }}>
                  {auditError}
                </div>
              )}
              {demoError && (
                <div className="lg-alert danger" style={{ margin: '12px 0' }}>
                  {demoError}
                </div>
              )}

              <div className="hero-metrics">
                <div className="hero-metric-pill">
                  <strong>100% (30/30)</strong>
                  <span>Benchmark regression recall</span>
                </div>
                <div className="hero-metric-pill">
                  <strong>0% Noise</strong>
                  <span>Dynamic banner false-alarm rate</span>
                </div>
                <div className="hero-metric-pill">
                  <strong>$0 Gate</strong>
                  <span>Vision AI skipped on clean runs</span>
                </div>
              </div>
            </div>

            {/* Architectural Wireframe Diff Inspector — Zero Chopped Words */}
            <div className="demo-window">
              <div className="demo-topbar">
                <div className="demo-dots">
                  <span />
                  <span />
                  <span />
                </div>
                <span className="mono" style={{ fontSize: 11.5 }}>
                  checkout-mobile • 4.20% diff
                </span>
                <span className="badge danger">Regression Flagged</span>
              </div>
              <div className="demo-stage">
                <div className="split-box">
                  <div className="split-scanline" aria-hidden="true" />
                  <div className="split-divider" style={{ left: `${sliderPct}%` }} aria-hidden="true">
                    <span className="split-handle">↔</span>
                  </div>

                  {/* Layer 1: Approved Baseline Wireframe */}
                  <div className="split-layer split-before" style={{ clipPath: `inset(0 ${100 - sliderPct}% 0 0)` }}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="badge ok">Baseline Verified</span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        1440×900 • 0 errors
                      </span>
                    </div>
                    <div className="wire-grid">
                      <div className="wire-panel">
                        <div>
                          <div className="wire-line" style={{ width: '58%' }} />
                          <div className="wire-line" style={{ width: '88%', opacity: 0.55 }} />
                          <div className="wire-line" style={{ width: '70%', opacity: 0.4 }} />
                        </div>
                        <span className="wire-btn ok">Checkout CTA</span>
                      </div>
                      <div className="wire-panel">
                        <div>
                          <div className="wire-line" style={{ width: '48%' }} />
                          <div className="wire-line" style={{ width: '82%', opacity: 0.55 }} />
                        </div>
                        <span className="badge ok">0px overflow</span>
                      </div>
                    </div>
                  </div>

                  {/* Layer 2: Broken Post-Deploy Wireframe */}
                  <div className="split-layer split-after" style={{ clipPath: `inset(0 0 0 ${sliderPct}%)` }}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="badge ok">Baseline</span>
                      <span className="badge danger">After Deploy • Clipped</span>
                    </div>
                    <div className="wire-grid">
                      <div className="wire-panel">
                        <div>
                          <div className="wire-line" style={{ width: '58%' }} />
                          <div className="wire-line" style={{ width: '88%', opacity: 0.55 }} />
                        </div>
                        <span className="wire-btn ok">Checkout CTA</span>
                      </div>
                      <div className="wire-panel" style={{ borderColor: 'var(--danger-border)' }}>
                        <div>
                          <div className="wire-line" style={{ width: '65%', background: 'var(--danger-border)' }} />
                          <div className="wire-line" style={{ width: '92%', background: 'var(--danger-border)' }} />
                        </div>
                        <span className="wire-btn broken">CTA +28px Clipped</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="row" style={{ marginTop: 14, justifyContent: 'space-between' }}>
                  <label
                    htmlFor="hero-diff-slider"
                    style={{
                      fontSize: 12,
                      color: 'var(--muted)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      flex: 1,
                    }}
                  >
                    <span>Compare slider</span>
                    <input
                      id="hero-diff-slider"
                      name="sliderPct"
                      type="range"
                      min={15}
                      max={85}
                      value={sliderPct}
                      onChange={(e) => setSliderPct(Number(e.target.value))}
                      style={{ flex: 1, padding: 0, border: 'none' }}
                    />
                  </label>
                  <span className="badge indigo">AI: Clipped CTA + 500 /cart.js</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="logo-strip">
          <div className="container logo-strip-inner">
            <span>Built for modern teams</span>
            <span>WordPress &amp; WooCommerce Agencies</span>
            <span>Webflow Studios</span>
            <span>Shopify Plus Teams</span>
            <span>Next.js CI/CD Pipelines</span>
          </div>
        </div>

        <section className="section section-subtle" style={{ padding: '56px 0' }}>
          <div className="container">
            <div className="section-header" style={{ marginBottom: 32 }}>
              <span className="section-eyebrow">What It Solves</span>
              <h2>4 real bugs LayoutGuard catches on every deploy</h2>
              <p>See immediately what breaks on live sites even when server uptime says 200 OK.</p>
            </div>
            <div className="grid-4">
              <div className="card">
                <span className="badge danger" style={{ marginBottom: 10 }}>Checkout Bug</span>
                <strong style={{ display: 'block', marginBottom: 6 }}>Clipped / Hidden Buttons</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 13.5, margin: 0 }}>
                  Detects when CSS overflow or z-index hides your Buy, Sign Up, or Checkout button.
                </p>
              </div>
              <div className="card">
                <span className="badge warn" style={{ marginBottom: 10 }}>Mobile 390px</span>
                <strong style={{ display: 'block', marginBottom: 6 }}>Broken Mobile Menus</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 13.5, margin: 0 }}>
                  Flags overlapping navbars, text collisions, and horizontal page overflow on mobile.
                </p>
              </div>
              <div className="card">
                <span className="badge indigo" style={{ marginBottom: 10 }}>Runtime Signal</span>
                <strong style={{ display: 'block', marginBottom: 6 }}>500 Assets &amp; JS Crashes</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 13.5, margin: 0 }}>
                  Captures broken images, failed CSS/JS files, and console errors alongside screenshots.
                </p>
              </div>
              <div className="card">
                <span className="badge ok" style={{ marginBottom: 10 }}>Zero Noise</span>
                <strong style={{ display: 'block', marginBottom: 6 }}>Ignores Cookie Banners</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 13.5, margin: 0 }}>
                  Filters out rotating ads, timestamps, and chat widgets so you never get false alarms.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="features" className="section">
          <div className="container">
            <div className="section-header">
              <span className="section-eyebrow">Architecture</span>
              <h2>Enterprise visual QA without noisy false alerts</h2>
              <p>Catch layout shifts, clipped CTAs, broken images, and JS errors across every client URL.</p>
            </div>
            <div className="grid-3">
              <article className="card interactive">
                <div className="icon-box">
                  <ShieldCheckIcon />
                </div>
                <h3>Deterministic Pixel &amp; DOM Gate</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 14 }}>
                  Clean pages pass via perceptual pixel diff, DOM hash, overflow bounds, and console/5xx tracking—skipping
                  Vision AI at $0 cost.
                </p>
                <span className="badge ok">Stage 1 • Zero AI Cost</span>
              </article>

              <article className="card interactive">
                <div className="icon-box">
                  <SparklesIcon />
                </div>
                <h3>Noise-Filtered Vision AI</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 14 }}>
                  Mask rotating banners and let schema-validated Vision AI ignore harmless dynamic copy—while never
                  hiding real layout or asset breakage.
                </p>
                <span className="badge indigo">Stage 2 • Strict JSON Schema</span>
              </article>

              <article className="card interactive">
                <div className="icon-box">
                  <FileReportIcon />
                </div>
                <h3>Shareable Agency Proof</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 14 }}>
                  Generate a clean read-only reliability link for retainers proving every CMS update and production
                  deploy passed visual inspection.
                </p>
                <span className="badge">Signed Read-Only URL</span>
              </article>
            </div>
          </div>
        </section>

        <section id="workflow" className="section section-subtle">
          <div className="container">
            <div className="section-header">
              <span className="section-eyebrow">Workflow</span>
              <h2>Approved baseline to Slack alert in 3 steps</h2>
              <p>Human-approved baselines ensure visual regressions are never silently accepted.</p>
            </div>
            <div className="grid-3">
              <div className="card">
                <span className="step-num">STEP 01</span>
                <div className="icon-box">
                  <LayersIcon />
                </div>
                <strong>Capture Approved Baseline</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 0 }}>
                  Paste a URL or import your XML sitemap to store Desktop (1440×900) and Mobile (390×844) baselines.
                </p>
              </div>
              <div className="card">
                <span className="step-num">STEP 02</span>
                <div className="icon-box">
                  <PlayIcon />
                </div>
                <strong>Run on Schedule or Deploy</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 0 }}>
                  Monitor on cron cadences or trigger automatically from GitHub Actions, Vercel, or Webflow webhooks.
                </p>
              </div>
              <div className="card">
                <span className="step-num">STEP 03</span>
                <div className="icon-box">
                  <CheckIcon />
                </div>
                <strong>Inspect Side-by-Side Diff</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 0 }}>
                  Review pixel diff overlays, AI CSS fix hints, and runtime errors—then mark fixed or promote baseline.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="pricing" className="section">
          <div className="container">
            <div className="section-header">
              <span className="section-eyebrow">Pricing</span>
              <h2>Predictable pricing as your client roster grows</h2>
              <p>Start free with full SSRF isolation and Playwright Desktop + Mobile checks.</p>
            </div>
            <div className="grid-4">
              <div className="card pricing-card">
                <strong>Starter</strong>
                <div className="price">
                  $0<span>/mo</span>
                </div>
                <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>For personal sites &amp; evaluation.</p>
                <ul className="feature-list">
                  <li><CheckIcon /><span>3 monitored URLs • Daily</span></li>
                  <li><CheckIcon /><span>Desktop + Mobile captures</span></li>
                  <li><CheckIcon /><span>100 Vision AI checks / mo</span></li>
                  <li><CheckIcon /><span>7-day artifact retention</span></li>
                </ul>
                <button type="button" className="secondary pricing-cta" onClick={() => onOpenAuth('signup')}>
                  Start Free
                </button>
              </div>

              <div className="card pricing-card">
                <strong>Solo</strong>
                <div className="price">
                  $29<span>/mo</span>
                </div>
                <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>For indie builders &amp; freelancers.</p>
                <ul className="feature-list">
                  <li><CheckIcon /><span>15 monitored URLs • 6h checks</span></li>
                  <li><CheckIcon /><span>Slack &amp; Email alert channels</span></li>
                  <li><CheckIcon /><span>500 Vision AI checks / mo</span></li>
                  <li><CheckIcon /><span>90-day incident retention</span></li>
                </ul>
                <button type="button" className="secondary pricing-cta" onClick={() => onOpenAuth('signup')}>
                  Choose Solo
                </button>
              </div>

              <div className="card pricing-card highlight">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>Agency</strong>
                  <span className="badge indigo">Popular</span>
                </div>
                <div className="price">
                  $59<span>/mo</span>
                </div>
                <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>For client retainers &amp; studios.</p>
                <ul className="feature-list">
                  <li><CheckIcon /><span>60 monitored URLs • Hourly</span></li>
                  <li><CheckIcon /><span>Shareable read-only reports</span></li>
                  <li><CheckIcon /><span>2,000 Vision AI checks / mo</span></li>
                  <li><CheckIcon /><span>CI/CD webhooks + GST billing</span></li>
                </ul>
                <button type="button" className="primary pricing-cta" onClick={() => onOpenAuth('signup')}>
                  Start with Agency
                </button>
              </div>

              <div className="card pricing-card">
                <strong>Team</strong>
                <div className="price">
                  $129<span>/mo</span>
                </div>
                <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>For high-frequency SaaS deploys.</p>
                <ul className="feature-list">
                  <li><CheckIcon /><span>150 monitored URLs • 5-min</span></li>
                  <li><CheckIcon /><span>Priority deploy &amp; cron queue</span></li>
                  <li><CheckIcon /><span>6,000 Vision AI checks / mo</span></li>
                  <li><CheckIcon /><span>90-day audit &amp; artifact log</span></li>
                </ul>
                <button type="button" className="secondary pricing-cta" onClick={() => onOpenAuth('signup')}>
                  Choose Team
                </button>
              </div>
            </div>
          </div>
        </section>

        <section id="faq" className="section section-subtle">
          <div className="container">
            <div className="section-header">
              <span className="section-eyebrow">FAQ</span>
              <h2>Common engineering questions</h2>
            </div>
            <div className="grid-3">
              <div className="card">
                <strong>How is this different from UptimeRobot?</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 0 }}>
                  Uptime monitors only verify HTTP 200. LayoutGuard renders Chromium across Desktop and Mobile to catch CSS
                  breakage, overlapping menus, clipped CTAs, and JS console errors.
                </p>
              </div>
              <div className="card">
                <strong>How do you prevent false alarms?</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 0 }}>
                  Mask volatile CSS selectors per page, and let Stage 2 Vision AI filter dynamic carousels while never
                  suppressing real console or 5xx asset failures.
                </p>
              </div>
              <div className="card">
                <strong>Is workspace tenant data isolated?</strong>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 0 }}>
                  Yes. Every tenant query enforces PostgreSQL Row-Level Security (RLS) and browser checks execute in
                  ephemeral, SSRF-protected contexts.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="container footer">
        <span>© {new Date().getFullYear()} LayoutGuard AI — Visual Regression &amp; Layout Monitoring</span>
        <nav aria-label="Footer legal links" style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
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
