import { BrandLogoMark, MoonIcon, SunIcon } from './Icons.js';

export type LegalRoutePath = '/terms' | '/privacy' | '/refund-policy' | '/contact';

export function isLegalRoute(pathname: string): pathname is LegalRoutePath {
  return (
    pathname === '/terms' ||
    pathname === '/privacy' ||
    pathname === '/refund-policy' ||
    pathname === '/contact'
  );
}

interface LegalPageProps {
  path: LegalRoutePath;
  onNavigate: (path: LegalRoutePath) => void;
  onBackHome: () => void;
  theme?: 'dark' | 'light' | undefined;
  onToggleTheme?: (() => void) | undefined;
}

const SUPPORT_EMAIL = 'support@layoutguard.ai';

export function LegalPage({ path, onNavigate, onBackHome, theme = 'dark', onToggleTheme }: LegalPageProps) {
  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)' }}>
      <header className="navbar">
        <div className="navbar-inner">
          <a
            href="/"
            className="brand"
            onClick={(e) => {
              e.preventDefault();
              onBackHome();
            }}
          >
            <span className="brand-mark">
              <BrandLogoMark />
            </span>
            <span>LayoutGuard</span>
          </a>
          <nav className="nav-center" aria-label="Legal navigation">
            <a
              href="/terms"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/terms');
              }}
            >
              Terms
            </a>
            <a
              href="/privacy"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/privacy');
              }}
            >
              Privacy
            </a>
            <a
              href="/refund-policy"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/refund-policy');
              }}
            >
              Refund Policy
            </a>
            <a
              href="/contact"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/contact');
              }}
            >
              Contact
            </a>
          </nav>
          <div className="nav-actions">
            {onToggleTheme && (
              <button
                type="button"
                className="lg-theme-toggle"
                onClick={onToggleTheme}
                aria-label="Toggle color theme"
              >
                {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
              </button>
            )}
            <button type="button" className="secondary sm" onClick={onBackHome}>
              ← Home
            </button>
          </div>
        </div>
      </header>

      <main className="container" style={{ padding: '36px 20px 64px', maxWidth: 840 }}>
        <article className="card" style={{ padding: 28, lineHeight: 1.65 }}>
          {path === '/terms' && (
            <>
              <h1 style={{ marginTop: 0 }}>Terms of Service</h1>
              <p style={{ color: 'var(--muted)', fontSize: 13 }}>
                Effective Date: December 2026 • LayoutGuard AI
              </p>
              <h3>1. Authorized Monitoring &amp; Acceptable Use</h3>
              <p>
                You may only monitor URLs, domains, and staging environments that you own or have explicit
                authorization to test. You agree not to use LayoutGuard AI for unauthorized scraping,
                credential stuffing, denial-of-service probes, or bypassing security controls on third-party
                infrastructure.
              </p>
              <h3>2. Accounts, Workspaces &amp; Security</h3>
              <p>
                You are responsible for safeguarding your account credentials, TOTP/session access, and any
                optional staging cookies or custom headers stored in your workspace. We isolate workspace data
                via PostgreSQL Row-Level Security and restrict automated browser traffic against private or
                metadata networks.
              </p>
              <h3>3. Subscriptions, Billing &amp; Usage Limits</h3>
              <p>
                Paid plans (Solo, Agency, Team) are billed monthly via our payment partners (Dodo Payments
                for global USD cards and Razorpay for INR/UPI). Plan limits (monitored pages, check frequency,
                monthly AI analyses, and retention window) apply as described on the Pricing page.
              </p>
              <h3>4. Limitation of Liability</h3>
              <p>
                LayoutGuard AI provides automated QA diagnostics on an &ldquo;as-is&rdquo; basis. To the
                maximum extent permitted by applicable law, LayoutGuard AI is not liable for indirect,
                incidental, or consequential damages, and aggregate liability is capped at the fees paid by you
                in the 3 months preceding a claim.
              </p>
            </>
          )}

          {path === '/privacy' && (
            <>
              <h1 style={{ marginTop: 0 }}>Privacy Policy</h1>
              <p style={{ color: 'var(--muted)', fontSize: 13 }}>
                Effective Date: December 2026 • LayoutGuard AI
              </p>
              <h3>1. Information We Collect</h3>
              <p>
                We collect your account registration details (name, email, Argon2id-hashed password),
                workspace billing metadata (GSTIN, billing state, payment provider IDs), monitored URLs, and
                optional alert channel or staging auth credentials.
              </p>
              <h3>2. Encryption &amp; Secret Protection</h3>
              <p>
                Slack webhook URLs, alert email targets, and staging authentication headers/cookies are
                encrypted at rest using AES-256-GCM with per-record nonces and tenant-bound AAD. Staging auth
                credentials are applied exclusively to your configured target origin.
              </p>
              <h3>3. Retention &amp; Vision AI Handling</h3>
              <p>
                Captured screenshots, diffs, and run records are retained for <strong>7 days</strong> on
                Starter (Free) workspaces and <strong>90 days</strong> on paid workspaces, after which automated
                retention deletes expired objects and rows. When Stage 2 Vision AI analysis is enabled and
                triggered by a deterministic layout change, only changed viewport captures are sent to the
                configured Vision AI provider to summarize visual defects.
              </p>
              <h3>4. Data Deletion Requests</h3>
              <p>
                You may delete pages, projects, or request full workspace deletion at any time by contacting{' '}
                <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
              </p>
            </>
          )}

          {path === '/refund-policy' && (
            <>
              <h1 style={{ marginTop: 0 }}>Refund &amp; Cancellation Policy</h1>
              <p style={{ color: 'var(--muted)', fontSize: 13 }}>
                Effective Date: December 2026 • LayoutGuard AI
              </p>
              <h3>1. Cancellation Policy</h3>
              <p>
                You can cancel your recurring Solo, Agency, or Team subscription at any time from your
                workspace Billing tab (via Dodo Payments Customer Portal or Razorpay subscription
                management). Cancellations take effect at the end of the current billing period, and you
                retain full paid access until that date.
              </p>
              <h3>2. 7-Day First-Time Refund Guarantee</h3>
              <p>
                For first-time paid subscriptions, if LayoutGuard AI does not meet your visual QA expectations,
                you may request a full refund within <strong>7 days</strong> of your initial payment. Approved
                refunds are processed back to your original payment method within 5–10 business days, and your
                workspace reverts to the Starter (Free) tier.
              </p>
              <h3>3. Billing Disputes</h3>
              <p>
                To request a refund or resolve a duplicate charge, email{' '}
                <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> with your workspace slug and payment or
                invoice reference.
              </p>
            </>
          )}

          {path === '/contact' && (
            <>
              <h1 style={{ marginTop: 0 }}>Contact &amp; Support</h1>
              <p style={{ color: 'var(--muted)', fontSize: 13 }}>LayoutGuard AI Support</p>
              <p>
                Have questions about visual regression setup, billing, refunds, or responsible security
                disclosure? Reach our engineering &amp; support team directly:
              </p>
              <ul>
                <li>
                  <strong>Support &amp; Billing Email:</strong>{' '}
                  <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
                </li>
                <li>
                  <strong>Typical Response Time:</strong> Within 1 business day (24 hours for active paid
                  workspaces)
                </li>
                <li>
                  <strong>Security &amp; Abuse Reports:</strong> Include the affected domain, timestamp, and
                  reproduction details in your email so we can investigate immediately.
                </li>
              </ul>
            </>
          )}
        </article>
      </main>
    </div>
  );
}
