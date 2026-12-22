import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ApiClient,
  type BillingSummary,
  type ChannelItem,
  type CheckRunItem,
  type IncidentItem,
  type PageItem,
  type ProjectItem,
  type VisualDiffItem,
  type WebhookItem,
  type WorkspaceSummary,
} from './api.js';
import { DiffViewer } from './DiffViewer.js';
import { LandingPage } from './LandingPage.js';

const api = new ApiClient(import.meta.env.VITE_API_ORIGIN ?? 'http://localhost:3001');

type TabKey =
  | 'overview'
  | 'projects'
  | 'runs'
  | 'incidents'
  | 'channels'
  | 'webhooks'
  | 'reports'
  | 'billing'
  | 'settings';

const NOISE_PRESETS: Array<{ label: string; selector: string }> = [
  { label: '+ Cookie Banners', selector: '#onetrust-banner-sdk, .cookie-banner, .cc-window' },
  { label: '+ Chat Widgets', selector: '#intercom-container, .crisp-client, #hubspot-messages-iframe-container' },
  { label: '+ Carousels', selector: '.slick-slider, .swiper-wrapper' },
];

export function App() {
  const [user, setUser] = useState<{ id: string; email: string; displayName: string } | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWs, setActiveWs] = useState<string>('');
  const [tab, setTab] = useState<TabKey>('overview');
  const [showAuth, setShowAuth] = useState(false);
  const [authMode, setAuthMode] = useState<
    'login' | 'signup' | 'forgot' | 'reset' | 'check_email' | 'reset_sent'
  >('login');
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Auth form
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');

  // Workspace data
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [pages, setPages] = useState<PageItem[]>([]);
  const [runs, setRuns] = useState<CheckRunItem[]>([]);
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [members, setMembers] = useState<Array<{ user_id: string; role: string; created_at: string }>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<{ id: string; action: string; resource_type: string; created_at: string }>>([]);
  const [billing, setBilling] = useState<BillingSummary | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<VisualDiffItem[]>([]);
  const [reportLink, setReportLink] = useState<string | null>(null);
  const [newWebhookUrl, setNewWebhookUrl] = useState<string | null>(null);

  // Create forms
  const [wsName, setWsName] = useState('');
  const [wsSlug, setWsSlug] = useState('');
  const [projName, setProjName] = useState('');
  const [projOrigin, setProjOrigin] = useState('');
  const [targetPid, setTargetPid] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [sitemapUrl, setSitemapUrl] = useState('');
  const [maskSelectorsInput, setMaskSelectorsInput] = useState('');
  const [criticalSelectorsInput, setCriticalSelectorsInput] = useState('');
  const [thresholdPct, setThresholdPct] = useState('0.5');
  const [authorizedTarget, setAuthorizedTarget] = useState(false);

  // Channel, Webhook, Billing, Member, and Edit forms
  const [chanKind, setChanKind] = useState<'email' | 'slack_webhook'>('email');
  const [chanName, setChanName] = useState('');
  const [chanTarget, setChanTarget] = useState('');
  const [hookPid, setHookPid] = useState('');
  const [hookName, setHookName] = useState('');
  const [billingGstin, setBillingGstin] = useState('');
  const [billingState, setBillingState] = useState('');
  const [billingInvoices, setBillingInvoices] = useState<
    Array<{
      id: string;
      invoice_number: string;
      plan: string;
      total_paise: number;
      currency: string;
      issued_at: string;
    }>
  >([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'member' | 'admin' | 'owner'>('member');
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [editPageCron, setEditPageCron] = useState('');
  const [editPageWaitSel, setEditPageWaitSel] = useState('');
  const [editPageWaitMs, setEditPageWaitMs] = useState('');

  const loadMe = useCallback(async () => {
    try {
      const me = await api.request<{
        user: { id: string; email: string; displayName: string };
        csrfToken: string;
        memberships: WorkspaceSummary[];
      }>('/v1/auth/me');
      api.setCsrfToken(me.csrfToken);
      setUser(me.user);
      setWorkspaces(me.memberships);
      if (me.memberships[0] && !activeWs) {
        setActiveWs(me.memberships[0].id);
      }
    } catch {
      setUser(null);
    }
  }, [activeWs]);

  const loadWorkspaceData = useCallback(
    async (wid: string) => {
      if (!wid) return;
      try {
        const [p, pg, r, inc, ch, hk, mem, logs, bill, hist] = await Promise.all([
          api.request<ProjectItem[]>(`/v1/workspaces/${wid}/projects`),
          api.request<PageItem[]>(`/v1/workspaces/${wid}/pages`),
          api.request<CheckRunItem[]>(`/v1/workspaces/${wid}/check-runs`),
          api.request<IncidentItem[]>(`/v1/workspaces/${wid}/incidents`),
          api.request<ChannelItem[]>(`/v1/workspaces/${wid}/channels`).catch(() => []),
          api.request<WebhookItem[]>(`/v1/workspaces/${wid}/webhooks`).catch(() => []),
          api.request<Array<{ user_id: string; role: string; created_at: string }>>(`/v1/workspaces/${wid}/members`).catch(() => []),
          api.request<Array<{ id: string; action: string; resource_type: string; created_at: string }>>(`/v1/workspaces/${wid}/audit-logs`).catch(() => []),
          api.request<BillingSummary>(`/v1/workspaces/${wid}/billing`).catch(() => null),
          api
            .request<{
              invoices: Array<{
                id: string;
                invoice_number: string;
                plan: string;
                total_paise: number;
                currency: string;
                issued_at: string;
              }>;
            }>(`/v1/workspaces/${wid}/billing/history`)
            .catch(() => ({ invoices: [] })),
        ]);
        setProjects(p);
        setPages(pg);
        setRuns(r);
        setIncidents(inc);
        setChannels(ch);
        setWebhooks(hk);
        setMembers(mem);
        setAuditLogs(logs);
        setBilling(bill);
        setBillingGstin(bill?.gstin ?? '');
        setBillingState(bill?.billingState ?? '');
        setBillingInvoices(hist.invoices);
        if (p[0]) {
          if (!targetPid) setTargetPid(p[0].id);
          if (!hookPid) setHookPid(p[0].id);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to load workspace');
      }
    },
    [targetPid, hookPid],
  );

  useEffect(() => {
    void loadMe();
    void api
      .request<{ google: boolean }>('/v1/auth/providers')
      .then((res) => setGoogleEnabled(res.google))
      .catch(() => {});
  }, [loadMe]);

  useEffect(() => {
    const path = window.location.pathname;
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    const authError = params.get('authError');

    if (authError) {
      setShowAuth(true);
      setAuthMode('login');
      setError(
        authError === 'google_not_configured'
          ? 'Google Sign-In is not configured yet (set GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET).'
          : 'Google Sign-In could not be completed. Please try again.',
      );
      window.history.replaceState({}, '', '/');
      return;
    }

    if (!token) return;

    if (path === '/verify-email') {
      setShowAuth(true);
      setAuthMode('login');
      setBusy(true);
      void api
        .request('/v1/auth/verify-email', {
          method: 'POST',
          body: JSON.stringify({ token }),
        })
        .then(() => {
          setInfo('Email verified! You can now sign in.');
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : 'Email verification link is invalid or expired.');
        })
        .finally(() => {
          setBusy(false);
          window.history.replaceState({}, '', '/');
        });
    } else if (path === '/reset-password') {
      setShowAuth(true);
      setAuthMode('reset');
      setResetToken(token);
      window.history.replaceState({}, '', '/');
    }
  }, []);

  useEffect(() => {
    if (activeWs) void loadWorkspaceData(activeWs);
  }, [activeWs, loadWorkspaceData]);

  function addPreset(selector: string) {
    const current = maskSelectorsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!current.includes(selector)) {
      setMaskSelectorsInput([...current, selector].join(', '));
    }
  }

  async function handleAuth(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (authMode === 'signup') {
        await api.request('/v1/auth/signup', {
          method: 'POST',
          body: JSON.stringify({ email, password, displayName }),
        });
        setPassword('');
        setAuthMode('check_email');
      } else if (authMode === 'forgot') {
        await api.request('/v1/auth/password/forgot', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        setAuthMode('reset_sent');
      } else if (authMode === 'reset') {
        await api.request('/v1/auth/password/reset', {
          method: 'POST',
          body: JSON.stringify({ token: resetToken, newPassword }),
        });
        setInfo('Password updated! You can now sign in.');
        setResetToken('');
        setNewPassword('');
        setAuthMode('login');
      } else {
        const res = await api.request<{
          user: { id: string; email: string; displayName: string };
          csrfToken: string;
        }>('/v1/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        api.setCsrfToken(res.csrfToken);
        setPassword('');
        setShowAuth(false);
        await loadMe();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setBusy(true);
    try {
      await api.request('/v1/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session state even if server session already expired
    } finally {
      api.setCsrfToken(null);
      setUser(null);
      setWorkspaces([]);
      setActiveWs('');
      setProjects([]);
      setPages([]);
      setRuns([]);
      setIncidents([]);
      setChannels([]);
      setWebhooks([]);
      setMembers([]);
      setAuditLogs([]);
      setBilling(null);
      setSelectedRunId(null);
      setDiffs([]);
      setReportLink(null);
      setNewWebhookUrl(null);
      setTab('overview');
      setShowAuth(false);
      setPassword('');
      setError(null);
      setInfo(null);
      setBusy(false);
    }
  }

  async function handleCreateWorkspace(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const ws = await api.request<{ id: string }>('/v1/workspaces', {
        method: 'POST',
        body: JSON.stringify({ name: wsName, slug: wsSlug }),
      });
      setWsName('');
      setWsSlug('');
      await loadMe();
      setActiveWs(ws.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Workspace creation failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateProject(e: FormEvent) {
    e.preventDefault();
    if (!activeWs) return;
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      await api.request(`/v1/workspaces/${activeWs}/projects`, {
        method: 'POST',
        body: JSON.stringify({ name: projName, siteOrigin: projOrigin }),
      });
      setProjName('');
      setProjOrigin('');
      setInfo('Project created.');
      await loadWorkspaceData(activeWs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Project creation failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleAddPage(e: FormEvent) {
    e.preventDefault();
    if (!activeWs || !targetPid) return;
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      const masks = maskSelectorsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const criticals = criticalSelectorsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      await api.request(`/v1/workspaces/${activeWs}/projects/${targetPid}/pages`, {
        method: 'POST',
        body: JSON.stringify({
          url: targetUrl,
          authorizedTarget,
          maskSelectors: masks,
          criticalSelectors: criticals,
          thresholdPct: Number(thresholdPct) || 0.5,
        }),
      });
      setTargetUrl('');
      setMaskSelectorsInput('');
      setCriticalSelectorsInput('');
      setAuthorizedTarget(false);
      setInfo('Page added and baseline capture queued.');
      await loadWorkspaceData(activeWs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to add page');
    } finally {
      setBusy(false);
    }
  }

  async function handleImportSitemap(e: FormEvent) {
    e.preventDefault();
    if (!activeWs || !targetPid) return;
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      const res = await api.request<{ imported: number; skipped: number }>(
        `/v1/workspaces/${activeWs}/projects/${targetPid}/pages/import-sitemap`,
        {
          method: 'POST',
          body: JSON.stringify({ sitemapUrl, authorizedTarget: true }),
        },
      );
      setSitemapUrl('');
      setInfo(`Sitemap imported: ${res.imported} new pages queued (${res.skipped} skipped).`);
      await loadWorkspaceData(activeWs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sitemap import failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateChannel(e: FormEvent) {
    e.preventDefault();
    if (!activeWs) return;
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      await api.request(`/v1/workspaces/${activeWs}/channels`, {
        method: 'POST',
        body: JSON.stringify(
          chanKind === 'email'
            ? { kind: 'email', name: chanName, email: chanTarget }
            : { kind: 'slack_webhook', name: chanName, webhookUrl: chanTarget },
        ),
      });
      setChanName('');
      setChanTarget('');
      setInfo('Alert channel saved (encrypted at rest).');
      await loadWorkspaceData(activeWs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to add channel');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateWebhook(e: FormEvent) {
    e.preventDefault();
    if (!activeWs || !hookPid) return;
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      const res = await api.request<{ triggerUrl: string }>(`/v1/workspaces/${activeWs}/webhooks`, {
        method: 'POST',
        body: JSON.stringify({ projectId: hookPid, name: hookName }),
      });
      setHookName('');
      setNewWebhookUrl(res.triggerUrl);
      setInfo('Webhook created! Copy the trigger URL now — it will not be shown again.');
      await loadWorkspaceData(activeWs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create webhook');
    } finally {
      setBusy(false);
    }
  }

  async function openRunDiff(runId: string) {
    if (!activeWs) return;
    setError(null);
    try {
      setSelectedRunId(runId);
      const d = await api.request<VisualDiffItem[]>(`/v1/workspaces/${activeWs}/check-runs/${runId}/diffs`);
      setDiffs(d);
      setTab('runs');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load diff');
    }
  }

  async function handleIncidentAction(
    incident: IncidentItem,
    action: 'ack' | 'mark-fixed' | 'approve-baseline',
  ) {
    if (!activeWs) return;
    setError(null);
    setBusy(true);
    try {
      const body =
        action === 'approve-baseline'
          ? JSON.stringify({ runId: incident.latest_run_id, viewports: ['desktop', 'mobile'] })
          : undefined;
      await api.request(`/v1/workspaces/${activeWs}/incidents/${incident.id}/${action}`, {
        method: 'POST',
        ...(body ? { body } : {}),
      });
      setInfo(`Incident updated (${action}).`);
      await loadWorkspaceData(activeWs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateReport(projectId: string) {
    if (!activeWs) return;
    setError(null);
    try {
      const res = await api.request<{ shareToken: string }>(`/v1/workspaces/${activeWs}/reports`, {
        method: 'POST',
        body: JSON.stringify({ projectId, days: 30 }),
      });
      setReportLink(`${import.meta.env.VITE_API_ORIGIN ?? 'http://localhost:3001'}/r/${res.shareToken}`);
      setTab('reports');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to generate report');
    }
  }

  async function handleRazorpayUpgrade(plan: 'solo' | 'agency' | 'team') {
    if (!activeWs) return;
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      const order = await api.request<{
        orderId: string;
        amount: number;
        currency: string;
        keyId: string;
        planLabel: string;
      }>(`/v1/workspaces/${activeWs}/billing/razorpay/order`, {
        method: 'POST',
        body: JSON.stringify({ plan }),
      });

      await new Promise<void>((resolve, reject) => {
        const win = window as unknown as {
          Razorpay?: new (opts: Record<string, unknown>) => { open(): void };
        };
        if (win.Razorpay) {
          resolve();
          return;
        }
        const script = document.createElement('script');
        script.src = 'https://checkout.razorpay.com/v1/checkout.js';
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Failed to load Razorpay Checkout'));
        document.body.appendChild(script);
      });

      const RazorpayCtor = (
        window as unknown as { Razorpay: new (opts: Record<string, unknown>) => { open(): void } }
      ).Razorpay;

      const rzp = new RazorpayCtor({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: 'LayoutGuard AI',
        description: `${order.planLabel} Monthly Plan`,
        order_id: order.orderId,
        prefill: { name: user?.displayName ?? '', email: user?.email ?? '' },
        handler: async (resp: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          try {
            await api.request(`/v1/workspaces/${activeWs}/billing/razorpay/verify`, {
              method: 'POST',
              body: JSON.stringify({
                razorpayOrderId: resp.razorpay_order_id,
                razorpayPaymentId: resp.razorpay_payment_id,
                razorpaySignature: resp.razorpay_signature,
              }),
            });
            setInfo(`Upgraded to ${order.planLabel} plan!`);
            await Promise.all([loadMe(), loadWorkspaceData(activeWs)]);
          } catch (err: unknown) {
            setError(err instanceof Error ? err.message : 'Payment verification failed');
          }
        },
      });
      rzp.open();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to start Razorpay checkout');
    } finally {
      setBusy(false);
    }
  }

  if (!user) {
    if (!showAuth) {
      return (
        <LandingPage
          api={api}
          onOpenAuth={(mode) => {
            setAuthMode(mode);
            setShowAuth(true);
          }}
        />
      );
    }

    return (
      <div style={{ minHeight: '100vh', background: 'var(--bg-subtle)', padding: '48px 16px' }}>
        <div className="card" style={{ maxWidth: 420, margin: '0 auto' }}>
          <button type="button" className="secondary sm" style={{ marginBottom: 14 }} onClick={() => setShowAuth(false)}>
            ← Back to Home
          </button>
          <div className="brand" style={{ marginBottom: 6 }}>
            <span className="brand-mark">LG</span>
            <span>LayoutGuard AI</span>
          </div>
          <p style={{ color: 'var(--muted)', fontSize: 13.5, marginTop: 0 }}>
            Sign in or create your agency workspace
          </p>

          <div className="row" style={{ marginBottom: 16 }}>
            <button
              type="button"
              className={authMode === 'login' ? 'primary sm' : 'secondary sm'}
              onClick={() => {
                setError(null);
                setInfo(null);
                setAuthMode('login');
              }}
            >
              Sign in
            </button>
            <button
              type="button"
              className={authMode === 'signup' ? 'primary sm' : 'secondary sm'}
              onClick={() => {
                setError(null);
                setInfo(null);
                setAuthMode('signup');
              }}
            >
              Create account
            </button>
          </div>

          {(authMode === 'login' || authMode === 'signup') && (
            <>
              <button
                type="button"
                className="secondary"
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  fontWeight: 600,
                }}
                onClick={() => {
                  if (!googleEnabled) {
                    setError(
                      'Google Sign-In needs GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET in .env. Use email/password or configure Google OAuth.',
                    );
                    return;
                  }
                  const apiOrigin = import.meta.env.VITE_API_ORIGIN ?? 'http://localhost:3001';
                  window.location.href = `${apiOrigin}/v1/auth/google`;
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.5 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.2-1.6H12z"
                  />
                </svg>
                <span>Continue with Google</span>
              </button>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  margin: '14px 0',
                  color: 'var(--muted)',
                  fontSize: 12,
                }}
              >
                <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
                <span>or continue with email</span>
                <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
              </div>
            </>
          )}

          {authMode === 'check_email' ? (
            <div style={{ display: 'grid', gap: 12 }}>
              <div
                style={{
                  padding: 14,
                  borderRadius: 8,
                  background: '#f0fdf4',
                  border: '1px solid #bbf7d0',
                  color: '#166534',
                  fontSize: 13.5,
                }}
              >
                <strong>Check your inbox!</strong>
                <div style={{ marginTop: 4 }}>
                  We sent a verification link to <strong>{email}</strong>. Click the link in the email to activate your
                  account.
                </div>
              </div>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setError(null);
                  setAuthMode('login');
                }}
              >
                Back to Sign In
              </button>
            </div>
          ) : authMode === 'reset_sent' ? (
            <div style={{ display: 'grid', gap: 12 }}>
              <div
                style={{
                  padding: 14,
                  borderRadius: 8,
                  background: '#f0fdf4',
                  border: '1px solid #bbf7d0',
                  color: '#166534',
                  fontSize: 13.5,
                }}
              >
                <strong>Password reset link sent</strong>
                <div style={{ marginTop: 4 }}>
                  If an account exists for <strong>{email}</strong>, check your inbox for the reset link.
                </div>
              </div>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setError(null);
                  setAuthMode('login');
                }}
              >
                Back to Sign In
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleAuth(e)} style={{ display: 'grid', gap: 10 }}>
              {authMode === 'forgot' ? (
                <>
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                    Enter your account email and we will send you a password reset link.
                  </div>
                  <input
                    type="email"
                    placeholder="Work email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </>
              ) : authMode === 'reset' ? (
                <>
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>Choose a new password for your account.</div>
                  <input
                    type="password"
                    placeholder="New password (min 10 chars)"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    required
                  />
                </>
              ) : (
                <>
                  {authMode === 'signup' && (
                    <input
                      placeholder="Full name"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      required
                    />
                  )}
                  <input
                    type="email"
                    placeholder="Work email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                  <input
                    type="password"
                    placeholder="Password (min 10 chars)"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </>
              )}
              <button type="submit" className="primary" disabled={busy}>
                {busy
                  ? 'Please wait…'
                  : authMode === 'signup'
                    ? 'Create Account'
                    : authMode === 'forgot'
                      ? 'Send Reset Link'
                      : authMode === 'reset'
                        ? 'Update Password'
                        : 'Sign In'}
              </button>
            </form>
          )}
          {authMode === 'login' && (
            <div style={{ marginTop: 10, textAlign: 'right' }}>
              <button
                type="button"
                className="secondary sm"
                onClick={() => {
                  setError(null);
                  setInfo(null);
                  setAuthMode('forgot');
                }}
              >
                Forgot password?
              </button>
            </div>
          )}
          {error && <p className="error">{error}</p>}
          {info && <p style={{ color: 'var(--ok)', fontSize: 13.5 }}>{info}</p>}
        </div>
      </div>
    );
  }

  const activeWorkspace = workspaces.find((w) => w.id === activeWs);
  const openIncidentsCount = incidents.filter((i) => i.status === 'open' || i.status === 'acknowledged').length;
  const aiSkippedCount = runs.filter((r) => !r.ai_called && r.status === 'passed').length;

  const navItems: Array<{ key: TabKey; label: string; count?: number }> = [
    { key: 'overview', label: 'Overview' },
    { key: 'projects', label: 'Projects & Pages', count: pages.length },
    { key: 'runs', label: 'Check Runs', count: runs.length },
    { key: 'incidents', label: 'Incidents', count: openIncidentsCount },
    { key: 'channels', label: 'Alert Channels', count: channels.length },
    { key: 'webhooks', label: 'Webhooks & CI/CD', count: webhooks.length },
    { key: 'reports', label: 'Client Reports' },
    { key: 'billing', label: 'Billing & Plan' },
    { key: 'settings', label: 'Settings & Audit' },
  ];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand" style={{ padding: '4px 6px' }}>
          <span className="brand-mark">LG</span>
          <span>LayoutGuard AI</span>
        </div>

        <select value={activeWs} onChange={(e) => setActiveWs(e.target.value)} aria-label="Workspace selector">
          <option value="">Select workspace…</option>
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name} ({w.role})
            </option>
          ))}
        </select>

        <nav className="sidebar-nav">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nav-item ${tab === item.key ? 'active' : ''}`}
              onClick={() => setTab(item.key)}
            >
              <span>{item.label}</span>
              {item.count !== undefined && <span className="badge">{item.count}</span>}
            </button>
          ))}
        </nav>

        <div style={{ marginTop: 'auto', paddingTop: 12, borderTop: '1px solid var(--border)', fontSize: 12.5 }}>
          <div style={{ fontWeight: 600 }}>{user.displayName}</div>
          <div style={{ color: 'var(--muted)', marginBottom: 8 }}>{user.email}</div>
          <button
            type="button"
            className="secondary sm"
            style={{ width: '100%' }}
            disabled={busy}
            onClick={() => void handleLogout()}
          >
            Sign out
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div>
            <strong style={{ fontSize: 16 }}>
              {navItems.find((n) => n.key === tab)?.label ?? 'Dashboard'}
            </strong>
            {activeWorkspace && (
              <span className="badge indigo" style={{ marginLeft: 10 }}>
                {activeWorkspace.plan} • {activeWorkspace.role}
              </span>
            )}
          </div>
          <button type="button" className="primary sm" onClick={() => setTab('projects')}>
            + Add Target URL
          </button>
        </header>

        <main className="content">
          {error && (
            <div className="card error row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
              <span>{error}</span>
              <button type="button" className="secondary sm" onClick={() => setError(null)}>
                Dismiss
              </button>
            </div>
          )}
          {info && (
            <div className="card row" style={{ justifyContent: 'space-between', marginBottom: 16, color: 'var(--ok)' }}>
              <span>{info}</span>
              <button type="button" className="secondary sm" onClick={() => setInfo(null)}>
                Dismiss
              </button>
            </div>
          )}

          {workspaces.length === 0 ? (
            <div className="card">
              <h3 style={{ marginTop: 0 }}>Create your first agency workspace</h3>
              <form onSubmit={(e) => void handleCreateWorkspace(e)} className="row">
                <input placeholder="Agency name" value={wsName} onChange={(e) => setWsName(e.target.value)} required />
                <input placeholder="slug (e.g. acme-web)" value={wsSlug} onChange={(e) => setWsSlug(e.target.value)} required />
                <button type="submit" className="primary" disabled={busy}>Create Workspace</button>
              </form>
            </div>
          ) : (
            <>
              {tab === 'overview' && (
                <>
                  <div className="grid-4" style={{ marginBottom: 20 }}>
                    <div className="card">
                      <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Client Projects</div>
                      <div className="stat-value">{projects.length}</div>
                    </div>
                    <div className="card">
                      <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Monitored Pages</div>
                      <div className="stat-value">{pages.length}</div>
                    </div>
                    <div className="card">
                      <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Open Incidents</div>
                      <div className="stat-value" style={{ color: openIncidentsCount > 0 ? 'var(--danger)' : 'var(--ok)' }}>
                        {openIncidentsCount}
                      </div>
                    </div>
                    <div className="card">
                      <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>AI Skipped ($0 runs)</div>
                      <div className="stat-value" style={{ color: 'var(--accent)' }}>{aiSkippedCount}</div>
                    </div>
                  </div>

                  <div className="card">
                    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                      <h3 style={{ margin: 0 }}>Recent Check Runs</h3>
                      <button type="button" className="secondary sm" onClick={() => setTab('runs')}>
                        View all →
                      </button>
                    </div>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Status</th>
                            <th>Trigger</th>
                            <th>Load Time</th>
                            <th>Pixel Diff</th>
                            <th>AI</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {runs.slice(0, 6).map((r) => (
                            <tr key={r.id}>
                              <td>
                                <span className={`badge ${r.status === 'regression' ? 'danger' : 'ok'}`}>
                                  {r.status}
                                </span>
                              </td>
                              <td>{r.trigger_source}</td>
                              <td>{r.diagnostics?.loadTimeMs ? `${r.diagnostics.loadTimeMs} ms` : '—'}</td>
                              <td>{r.pixel_diff_pct ?? '0'}%</td>
                              <td>{r.ai_called ? r.ai_model : 'Skipped ($0)'}</td>
                              <td>
                                <button type="button" className="secondary sm" onClick={() => void openRunDiff(r.id)}>
                                  Inspect Diff
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}

              {tab === 'projects' && (
                <>
                  <div className="card" style={{ marginBottom: 18 }}>
                    <h3 style={{ marginTop: 0 }}>Client Projects ({projects.length})</h3>
                    <form onSubmit={(e) => void handleCreateProject(e)} className="row" style={{ marginBottom: 16 }}>
                      <input placeholder="Client / Project name" value={projName} onChange={(e) => setProjName(e.target.value)} required />
                      <input placeholder="https://client.example" value={projOrigin} onChange={(e) => setProjOrigin(e.target.value)} required />
                      <button type="submit" className="primary" disabled={busy}>Add Project</button>
                    </form>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Project</th>
                            <th>Origin</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {projects.map((p) => (
                            <tr key={p.id}>
                              <td><strong>{p.name}</strong></td>
                              <td style={{ color: 'var(--text-secondary)' }}>{p.site_origin}</td>
                              <td className="row">
                                <button
                                  type="button"
                                  className="secondary sm"
                                  onClick={async () => {
                                    setError(null);
                                    const res = await api.request<{ queued: number }>(
                                      `/v1/workspaces/${activeWs}/projects/${p.id}/run-all`,
                                      { method: 'POST' },
                                    );
                                    setInfo(`Queued ${res.queued} checks for ${p.name}.`);
                                    await loadWorkspaceData(activeWs);
                                  }}
                                >
                                  Run All Pages
                                </button>
                                <button type="button" className="secondary sm" onClick={() => void handleCreateReport(p.id)}>
                                  Share Report
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  onClick={async () => {
                                    const raw = window.prompt(
                                      'Ignored third-party hosts (comma-separated):',
                                      (p.ignore_hosts ?? []).join(', '),
                                    );
                                    if (raw === null) return;
                                    const ignoreHosts = raw
                                      .split(',')
                                      .map((s) => s.trim())
                                      .filter(Boolean);
                                    await api.request(`/v1/workspaces/${activeWs}/projects/${p.id}`, {
                                      method: 'PATCH',
                                      body: JSON.stringify({ ignoreHosts }),
                                    });
                                    setInfo(`Updated ignore hosts for ${p.name}.`);
                                    await loadWorkspaceData(activeWs);
                                  }}
                                >
                                  Ignore Hosts
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  onClick={async () => {
                                    await api.request(`/v1/workspaces/${activeWs}/projects/${p.id}`, {
                                      method: 'PATCH',
                                      body: JSON.stringify({ archived: true }),
                                    });
                                    setInfo(`Archived ${p.name}.`);
                                    await loadWorkspaceData(activeWs);
                                  }}
                                >
                                  Archive
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="card" style={{ marginBottom: 18 }}>
                    <h3 style={{ marginTop: 0 }}>1-Click Sitemap.xml Bulk Import</h3>
                    <form onSubmit={(e) => void handleImportSitemap(e)} className="row">
                      <select value={targetPid} onChange={(e) => setTargetPid(e.target.value)}>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                      <input
                        style={{ flex: 1, minWidth: 260 }}
                        placeholder="https://client.example/sitemap.xml"
                        value={sitemapUrl}
                        onChange={(e) => setSitemapUrl(e.target.value)}
                        required
                      />
                      <button type="submit" className="primary" disabled={busy}>Import up to 25 Pages</button>
                    </form>
                  </div>

                  <div className="card">
                    <h3 style={{ marginTop: 0 }}>Add Monitored Page &amp; Noise Masks</h3>
                    <form onSubmit={(e) => void handleAddPage(e)} style={{ display: 'grid', gap: 12, marginBottom: 20 }}>
                      <div className="row">
                        <select value={targetPid} onChange={(e) => setTargetPid(e.target.value)}>
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                        <input
                          style={{ flex: 1, minWidth: 240 }}
                          placeholder="https://client.example/pricing"
                          value={targetUrl}
                          onChange={(e) => setTargetUrl(e.target.value)}
                          required
                        />
                        <input
                          style={{ width: 110 }}
                          placeholder="Diff %"
                          value={thresholdPct}
                          onChange={(e) => setThresholdPct(e.target.value)}
                        />
                      </div>
                      <div className="row">
                        <input
                          style={{ flex: 1, minWidth: 220 }}
                          placeholder="Mask CSS selectors (comma separated)"
                          value={maskSelectorsInput}
                          onChange={(e) => setMaskSelectorsInput(e.target.value)}
                        />
                        <input
                          style={{ flex: 1, minWidth: 220 }}
                          placeholder="Critical selectors (e.g. header nav, button.checkout)"
                          value={criticalSelectorsInput}
                          onChange={(e) => setCriticalSelectorsInput(e.target.value)}
                        />
                      </div>
                      <div className="row">
                        <span style={{ fontSize: 12, color: 'var(--muted)' }}>Noise mask presets:</span>
                        {NOISE_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            className="secondary sm"
                            onClick={() => addPreset(preset.selector)}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <label className="row" style={{ gap: 8, fontSize: 13.5 }}>
                          <input type="checkbox" checked={authorizedTarget} onChange={(e) => setAuthorizedTarget(e.target.checked)} />
                          <span>I own or am authorized to monitor this target</span>
                        </label>
                        <button type="submit" className="primary" disabled={busy}>Add &amp; Capture Baseline</button>
                      </div>
                    </form>

                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Target URL</th>
                            <th>Threshold</th>
                            <th>Status</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pages.map((pg) => (
                            <tr key={pg.id}>
                              <td>
                                <div>{pg.url}</div>
                                {pg.schedule_cron && (
                                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                                    Cron: <code>{pg.schedule_cron}</code>
                                    {pg.wait_for_selector ? ` • Wait: ${pg.wait_for_selector}` : ''}
                                    {pg.wait_ms != null ? ` (${pg.wait_ms}ms)` : ''}
                                  </div>
                                )}
                                {editingPageId === pg.id && (
                                  <div className="row" style={{ marginTop: 8, gap: 6 }}>
                                    <select
                                      value={editPageCron}
                                      onChange={(e) => setEditPageCron(e.target.value)}
                                    >
                                      <option value="">Manual only</option>
                                      <option value="0 9 * * *">Daily (9am UTC)</option>
                                      {billing?.plan !== 'starter' && (
                                        <option value="0 * * * *">Hourly (Solo+)</option>
                                      )}
                                      {(billing?.plan === 'agency' || billing?.plan === 'team') && (
                                        <option value="*/15 * * * *">Every 15m (Agency+)</option>
                                      )}
                                      {billing?.plan === 'team' && (
                                        <option value="*/5 * * * *">Every 5m (Team)</option>
                                      )}
                                    </select>
                                    <input
                                      style={{ width: 150 }}
                                      placeholder="wait_for_selector"
                                      value={editPageWaitSel}
                                      onChange={(e) => setEditPageWaitSel(e.target.value)}
                                    />
                                    <input
                                      style={{ width: 90 }}
                                      type="number"
                                      placeholder="wait_ms"
                                      value={editPageWaitMs}
                                      onChange={(e) => setEditPageWaitMs(e.target.value)}
                                    />
                                    <button
                                      type="button"
                                      className="primary sm"
                                      onClick={async () => {
                                        setError(null);
                                        try {
                                          await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}`, {
                                            method: 'PATCH',
                                            body: JSON.stringify({
                                              scheduleCron: editPageCron.trim() ? editPageCron.trim() : null,
                                              waitForSelector: editPageWaitSel.trim() ? editPageWaitSel.trim() : null,
                                              waitMs: editPageWaitMs.trim() ? Number(editPageWaitMs) : null,
                                            }),
                                          });
                                          setEditingPageId(null);
                                          setInfo(`Updated settings for ${pg.url}`);
                                          await loadWorkspaceData(activeWs);
                                        } catch (err: unknown) {
                                          setError(err instanceof Error ? err.message : 'Update failed');
                                        }
                                      }}
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary sm"
                                      onClick={() => setEditingPageId(null)}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                )}
                              </td>
                              <td>{pg.threshold_pct}%</td>
                              <td><span className={`badge ${pg.enabled ? 'ok' : ''}`}>{pg.enabled ? 'active' : 'paused'}</span></td>
                              <td className="row">
                                <button
                                  type="button"
                                  className="secondary sm"
                                  onClick={async () => {
                                    await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}/checks`, { method: 'POST' });
                                    setInfo(`Check queued for ${pg.url}`);
                                    await loadWorkspaceData(activeWs);
                                  }}
                                >
                                  Run Check
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  onClick={async () => {
                                    await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}`, {
                                      method: 'PATCH',
                                      body: JSON.stringify({ enabled: !pg.enabled }),
                                    });
                                    await loadWorkspaceData(activeWs);
                                  }}
                                >
                                  {pg.enabled ? 'Pause' : 'Resume'}
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  onClick={() => {
                                    setEditingPageId(pg.id);
                                    setEditPageCron(pg.schedule_cron ?? '');
                                    setEditPageWaitSel(pg.wait_for_selector ?? '');
                                    setEditPageWaitMs(pg.wait_ms != null ? String(pg.wait_ms) : '');
                                  }}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  onClick={async () => {
                                    await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}`, { method: 'DELETE' });
                                    setInfo(`Deleted ${pg.url}`);
                                    await loadWorkspaceData(activeWs);
                                  }}
                                >
                                  Delete
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}

              {tab === 'runs' && (
                <>
                  <div className="card">
                    <h3 style={{ marginTop: 0 }}>Check Runs ({runs.length})</h3>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Status</th>
                            <th>Trigger</th>
                            <th>Load Time</th>
                            <th>Pixel Diff</th>
                            <th>DOM</th>
                            <th>Console</th>
                            <th>AI</th>
                            <th>Inspect</th>
                          </tr>
                        </thead>
                        <tbody>
                          {runs.map((r) => (
                            <tr key={r.id}>
                              <td>
                                <span className={`badge ${r.status === 'regression' ? 'danger' : 'ok'}`}>
                                  {r.status}
                                </span>
                              </td>
                              <td>{r.trigger_source}</td>
                              <td>{r.diagnostics?.loadTimeMs ? `${r.diagnostics.loadTimeMs} ms` : '—'}</td>
                              <td>{r.pixel_diff_pct ?? '0'}%</td>
                              <td>{r.dom_changed ? 'changed' : 'same'}</td>
                              <td>{r.new_console_errors}</td>
                              <td>{r.ai_called ? r.ai_model : 'Skipped ($0)'}</td>
                              <td>
                                <button type="button" className="secondary sm" onClick={() => void openRunDiff(r.id)}>
                                  Inspect Diff
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  {selectedRunId && (() => {
                    const selectedRun = runs.find((r) => r.id === selectedRunId);
                    return (
                      <DiffViewer
                        api={api}
                        workspaceId={activeWs}
                        runId={selectedRunId}
                        diffs={diffs}
                        diagnostics={selectedRun?.diagnostics}
                        onAddMaskSelector={
                          selectedRun
                            ? async (selector: string) => {
                                const page = pages.find((p) => p.id === selectedRun.page_id);
                                const merged = [...new Set([...(page?.mask_selectors ?? []), selector])];
                                await api.request(`/v1/workspaces/${activeWs}/pages/${selectedRun.page_id}`, {
                                  method: 'PATCH',
                                  body: JSON.stringify({ maskSelectors: merged }),
                                });
                                setInfo(`Added noise mask "${selector}" to page.`);
                                await loadWorkspaceData(activeWs);
                              }
                            : undefined
                        }
                      />
                    );
                  })()}
                </>
              )}

              {tab === 'incidents' && (
                <div className="card">
                  <h3 style={{ marginTop: 0 }}>Incidents ({incidents.length})</h3>
                  {incidents.length === 0 ? (
                    <p style={{ color: 'var(--muted)' }}>No visual or functional regressions detected.</p>
                  ) : (
                    <div style={{ display: 'grid', gap: 12 }}>
                      {incidents.map((inc) => (
                        <div key={inc.id} className="card" style={{ marginBottom: 0 }}>
                          <div className="row" style={{ justifyContent: 'space-between' }}>
                            <div className="row">
                              <span className="badge danger">{inc.severity}</span>
                              <strong>{inc.title}</strong>
                              <span className="badge">{inc.status}</span>
                            </div>
                            <button type="button" className="secondary sm" onClick={() => void openRunDiff(inc.latest_run_id)}>
                              View Run Diff
                            </button>
                          </div>
                          <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>{inc.summary}</p>
                          <div className="row">
                            <button type="button" className="secondary sm" onClick={() => void handleIncidentAction(inc, 'ack')}>
                              Acknowledge
                            </button>
                            <button type="button" className="secondary sm" onClick={() => void handleIncidentAction(inc, 'mark-fixed')}>
                              Mark Fixed
                            </button>
                            <button type="button" className="primary sm" onClick={() => void handleIncidentAction(inc, 'approve-baseline')}>
                              Approve New Baseline
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === 'channels' && (
                <div className="card">
                  <h3 style={{ marginTop: 0 }}>Alert Channels ({channels.length})</h3>
                  <form onSubmit={(e) => void handleCreateChannel(e)} className="row" style={{ marginBottom: 16 }}>
                    <select value={chanKind} onChange={(e) => setChanKind(e.target.value as 'email' | 'slack_webhook')}>
                      <option value="email">Email Alert</option>
                      <option value="slack_webhook">Slack Webhook (hooks.slack.com)</option>
                    </select>
                    <input placeholder="Channel name (e.g. Ops Slack)" value={chanName} onChange={(e) => setChanName(e.target.value)} required />
                    <input
                      style={{ flex: 1, minWidth: 220 }}
                      placeholder={chanKind === 'email' ? 'alerts@agency.com' : 'https://hooks.slack.com/services/...'}
                      value={chanTarget}
                      onChange={(e) => setChanTarget(e.target.value)}
                      required
                    />
                    <button type="submit" className="primary" disabled={busy}>Add Channel</button>
                  </form>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Type</th>
                          <th>Status</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {channels.map((c) => (
                          <tr key={c.id}>
                            <td><strong>{c.name}</strong></td>
                            <td>{c.kind}</td>
                            <td><span className="badge ok">{c.enabled ? 'enabled' : 'disabled'}</span></td>
                            <td>
                              <button
                                type="button"
                                className="secondary sm"
                                onClick={async () => {
                                  await api.request(`/v1/workspaces/${activeWs}/channels/${c.id}`, { method: 'DELETE' });
                                  await loadWorkspaceData(activeWs);
                                }}
                              >
                                Remove
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {tab === 'webhooks' && (
                <div className="card">
                  <h3 style={{ marginTop: 0 }}>Deploy Webhooks &amp; CI/CD Triggers ({webhooks.length})</h3>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 13.5 }}>
                    Trigger visual checks automatically after a WordPress update, Webflow publish, or GitHub Actions deploy.
                  </p>
                  <form onSubmit={(e) => void handleCreateWebhook(e)} className="row" style={{ marginBottom: 16 }}>
                    <select value={hookPid} onChange={(e) => setHookPid(e.target.value)}>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                    <input placeholder="Webhook name (e.g. Production Deploy)" value={hookName} onChange={(e) => setHookName(e.target.value)} required />
                    <button type="submit" className="primary" disabled={busy}>Create Webhook</button>
                  </form>

                  {newWebhookUrl && (
                    <div className="card" style={{ background: 'var(--bg-subtle)', marginBottom: 16 }}>
                      <strong>Trigger URL (shown once):</strong>
                      <pre style={{ overflowX: 'auto', fontSize: 12.5, margin: '8px 0 0' }}>
                        {`curl -X POST "${newWebhookUrl}"`}
                      </pre>
                    </div>
                  )}

                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Status</th>
                          <th>Created</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {webhooks.map((w) => (
                          <tr key={w.id}>
                            <td><strong>{w.name}</strong></td>
                            <td><span className="badge ok">{w.enabled ? 'active' : 'disabled'}</span></td>
                            <td>{new Date(w.created_at).toLocaleDateString()}</td>
                            <td>
                              <button
                                type="button"
                                className="secondary sm"
                                onClick={async () => {
                                  await api.request(`/v1/workspaces/${activeWs}/webhooks/${w.id}`, { method: 'DELETE' });
                                  await loadWorkspaceData(activeWs);
                                }}
                              >
                                Revoke
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {tab === 'reports' && (
                <div className="card">
                  <h3 style={{ marginTop: 0 }}>White-Label Client QA Reports</h3>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                    Generate a redacted, printable client reliability report for any project from <strong>Projects &amp; Pages</strong>.
                  </p>
                  {reportLink && (
                    <div className="card" style={{ background: 'var(--bg-subtle)' }}>
                      <strong>Latest Shareable Report URL:</strong>
                      <div style={{ marginTop: 6 }}>
                        <a href={reportLink} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                          {reportLink}
                        </a>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tab === 'billing' && (
                <div style={{ display: 'grid', gap: 18 }}>
                  <div className="card">
                    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <h3 style={{ margin: '0 0 4px' }}>Current Plan: {billing?.planLabel ?? 'Starter (Free)'}</h3>
                        <div style={{ fontSize: 13.5, color: 'var(--muted)' }}>
                          Pages Used: <strong>{billing?.pagesUsed ?? pages.length}</strong> /{' '}
                          <strong>{billing?.maxPages ?? 3}</strong> • Monthly AI Limit:{' '}
                          <strong>{billing?.monthlyAiLimit ?? 100}</strong>
                        </div>
                      </div>
                      <span className="badge indigo">{(billing?.plan ?? 'starter').toUpperCase()}</span>
                    </div>
                  </div>

                  <div className="card">
                    <h3 style={{ marginTop: 0 }}>Upgrade via Razorpay (UPI / Cards / International)</h3>
                    {!billing?.razorpayConfigured && (
                      <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 0 }}>
                        Add <code>RAZORPAY_KEY_ID</code> and <code>RAZORPAY_KEY_SECRET</code> in <code>.env</code> to
                        enable live/test Razorpay checkout.
                      </p>
                    )}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                        gap: 14,
                      }}
                    >
                      {(billing?.plans ?? []).map((p) => {
                        const isCurrent = billing?.plan === p.key;
                        return (
                          <div
                            key={p.key}
                            style={{
                              padding: 16,
                              borderRadius: 10,
                              border: isCurrent ? '2px solid var(--accent)' : '1px solid var(--border)',
                              background: 'var(--bg-subtle)',
                            }}
                          >
                            <div style={{ fontWeight: 700, fontSize: 16 }}>{p.label}</div>
                            <div style={{ fontSize: 22, fontWeight: 800, margin: '6px 0' }}>
                              {p.priceInrDisplay}{' '}
                              <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--muted)' }}>
                                ({p.priceUsdDisplay})
                              </span>
                            </div>
                            <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12 }}>
                              Up to {p.maxPages} monitored pages • {p.monthlyAiLimit} AI checks/mo
                            </div>
                            <div className="row">
                              <button
                                type="button"
                                className={isCurrent ? 'secondary sm' : 'primary sm'}
                                disabled={busy || isCurrent}
                                onClick={() => {
                                  if (p.key !== 'starter') void handleRazorpayUpgrade(p.key);
                                }}
                              >
                                {isCurrent ? 'Current Plan' : 'One-Time Pass'}
                              </button>
                              {p.key !== 'starter' && !isCurrent && (
                                <button
                                  type="button"
                                  className="secondary sm"
                                  disabled={busy}
                                  onClick={async () => {
                                    setError(null);
                                    try {
                                      const sub = await api.request<{ shortUrl?: string | null; subscriptionId: string }>(
                                        `/v1/workspaces/${activeWs}/billing/subscribe`,
                                        { method: 'POST', body: JSON.stringify({ plan: p.key }) },
                                      );
                                      if (sub.shortUrl) {
                                        window.open(sub.shortUrl, '_blank', 'noopener,noreferrer');
                                      }
                                      setInfo(`Subscription created: ${sub.subscriptionId}`);
                                      await loadWorkspaceData(activeWs);
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Subscription failed');
                                    }
                                  }}
                                >
                                  Subscribe Monthly
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="card">
                    <h3 style={{ marginTop: 0 }}>Billing Profile (GSTIN &amp; State)</h3>
                    <form
                      className="row"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setError(null);
                        try {
                          await api.request(`/v1/workspaces/${activeWs}/billing/profile`, {
                            method: 'POST',
                            body: JSON.stringify({
                              gstin: billingGstin.trim() ? billingGstin.trim().toUpperCase() : null,
                              billingState: billingState.trim(),
                            }),
                          });
                          setInfo('Billing profile saved.');
                          await loadWorkspaceData(activeWs);
                        } catch (err: unknown) {
                          setError(err instanceof Error ? err.message : 'Failed to save billing profile');
                        }
                      }}
                    >
                      <input
                        placeholder="GSTIN (15 chars, optional)"
                        value={billingGstin}
                        onChange={(e) => setBillingGstin(e.target.value.toUpperCase())}
                        maxLength={15}
                      />
                      <input
                        placeholder="Billing State (e.g. Maharashtra)"
                        value={billingState}
                        onChange={(e) => setBillingState(e.target.value)}
                        required
                        minLength={2}
                      />
                      <button type="submit" className="secondary" disabled={busy}>
                        Save Billing Profile
                      </button>
                    </form>
                  </div>

                  <div className="card">
                    <h3 style={{ marginTop: 0 }}>Invoice History ({billingInvoices.length})</h3>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Invoice #</th>
                            <th>Plan</th>
                            <th>Amount</th>
                            <th>Issued</th>
                            <th>PDF</th>
                          </tr>
                        </thead>
                        <tbody>
                          {billingInvoices.map((inv) => (
                            <tr key={inv.id}>
                              <td><code>{inv.invoice_number}</code></td>
                              <td>{inv.plan}</td>
                              <td>{(inv.total_paise / 100).toFixed(2)} {inv.currency}</td>
                              <td>{new Date(inv.issued_at).toLocaleDateString()}</td>
                              <td>
                                <a
                                  href={api.billingInvoicePdfUrl(activeWs, inv.id)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  Download PDF
                                </a>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'settings' && (
                <>
                  <div className="card" style={{ marginBottom: 18 }}>
                    <h3 style={{ marginTop: 0 }}>Workspace Members ({members.length})</h3>
                    <form
                      className="row"
                      style={{ marginBottom: 14 }}
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setError(null);
                        try {
                          await api.request(`/v1/workspaces/${activeWs}/members`, {
                            method: 'POST',
                            body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
                          });
                          setInviteEmail('');
                          setInfo('Workspace member added.');
                          await loadWorkspaceData(activeWs);
                        } catch (err: unknown) {
                          setError(err instanceof Error ? err.message : 'Failed to add member');
                        }
                      }}
                    >
                      <input
                        type="email"
                        placeholder="teammate@company.com"
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        required
                      />
                      <select
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as 'member' | 'admin' | 'owner')}
                      >
                        <option value="member">member</option>
                        <option value="admin">admin</option>
                        <option value="owner">owner</option>
                      </select>
                      <button type="submit" className="primary" disabled={busy}>
                        Add Member
                      </button>
                    </form>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>User ID</th>
                            <th>Role</th>
                            <th>Joined</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {members.map((m) => (
                            <tr key={m.user_id}>
                              <td><code>{m.user_id}</code></td>
                              <td>
                                <select
                                  value={m.role}
                                  onChange={async (e) => {
                                    setError(null);
                                    try {
                                      await api.request(`/v1/workspaces/${activeWs}/members/${m.user_id}`, {
                                        method: 'PATCH',
                                        body: JSON.stringify({ role: e.target.value }),
                                      });
                                      await loadWorkspaceData(activeWs);
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Role update failed');
                                    }
                                  }}
                                >
                                  <option value="member">member</option>
                                  <option value="admin">admin</option>
                                  <option value="owner">owner</option>
                                </select>
                              </td>
                              <td>{new Date(m.created_at).toLocaleDateString()}</td>
                              <td>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  onClick={async () => {
                                    setError(null);
                                    try {
                                      await api.request(`/v1/workspaces/${activeWs}/members/${m.user_id}`, {
                                        method: 'DELETE',
                                      });
                                      await loadWorkspaceData(activeWs);
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Remove failed');
                                    }
                                  }}
                                >
                                  Remove
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div className="card">
                    <h3 style={{ marginTop: 0 }}>Security Audit Log</h3>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Action</th>
                            <th>Resource</th>
                            <th>Timestamp</th>
                          </tr>
                        </thead>
                        <tbody>
                          {auditLogs.map((log) => (
                            <tr key={log.id}>
                              <td><strong>{log.action}</strong></td>
                              <td>{log.resource_type}</td>
                              <td>{new Date(log.created_at).toLocaleString()}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
