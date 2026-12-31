import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  ApiClient,
  humanizeRunFailureCode,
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
import {
  ActivityIcon,
  AlertIcon,
  BrandLogoMark,
  CreditCardIcon,
  HomeGridIcon,
  LogOutIcon,
  MoonIcon,
  PlayIcon,
  SettingsIcon,
  SunIcon,
} from './Icons.js';
import { LandingPage } from './LandingPage.js';
import { isLegalRoute, LegalPage, type LegalRoutePath } from './LegalPages.js';
import { ButtonLoader, DashboardSkeleton, ScanRadarLoader, TopProgressBar } from './Loaders.js';

const API_ORIGIN =
  import.meta.env.VITE_API_ORIGIN ?? (import.meta.env.PROD ? '' : 'http://localhost:3001');
const DEMO_EMAIL = import.meta.env.VITE_DEMO_EMAIL ?? '';
const DEMO_PASSWORD = import.meta.env.VITE_DEMO_PASSWORD ?? '';
const api = new ApiClient(API_ORIGIN);

type TabKey = 'overview' | 'runs' | 'incidents' | 'settings' | 'billing';

const NOISE_PRESETS: Array<{ label: string; selector: string }> = [
  { label: '+ Cookie Banners', selector: '#onetrust-banner-sdk, .cookie-banner, .cc-window' },
  { label: '+ Chat Widgets', selector: '#intercom-container, .crisp-client, #hubspot-messages-iframe-container' },
  { label: '+ Carousels', selector: '.slick-slider, .swiper-wrapper' },
];

function slugifyWorkspaceName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function formatRunStatus(status: string): { label: string; tone: 'ok' | 'danger' | 'indigo' } {
  switch (status) {
    case 'regression':
      return { label: 'Issue Found', tone: 'danger' };
    case 'failed':
      return { label: 'Scan Error', tone: 'danger' };
    case 'analysis_failed':
      return { label: 'AI Analysis Error', tone: 'danger' };
    case 'baseline_created':
      return { label: 'Baseline Saved', tone: 'indigo' };
    case 'passed':
    case 'passed_noise_ignored':
      return { label: 'All Clear', tone: 'ok' };
    case 'analysis_skipped_quota':
    case 'skipped_quota':
      return { label: 'Quota Limit', tone: 'danger' };
    case 'queued':
      return { label: 'Queued', tone: 'indigo' };
    case 'running':
      return { label: 'Scanning...', tone: 'indigo' };
    default:
      return { label: status, tone: 'ok' };
  }
}

export function App() {
  const [user, setUser] = useState<{ id: string; email: string; displayName: string } | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWs, setActiveWs] = useState<string>('');
  const [tab, setTab] = useState<TabKey>('overview');
  const [legalPath, setLegalPath] = useState<LegalRoutePath | null>(() =>
    typeof window !== 'undefined' && isLegalRoute(window.location.pathname)
      ? window.location.pathname
      : null,
  );
  const [showAuth, setShowAuth] = useState(false);
  const [authMode, setAuthMode] = useState<
    'login' | 'signup' | 'forgot' | 'reset' | 'check_email' | 'reset_sent'
  >('login');
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [serverWaking, setServerWaking] = useState(false);
  const [wsLoading, setWsLoading] = useState(false);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window === 'undefined') return 'dark';
    return window.localStorage.getItem('lg_theme') === 'light' ? 'light' : 'dark';
  });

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

  // Quick-Start 1-click onboarding state
  const [showQuickMonitor, setShowQuickMonitor] = useState(false);
  const [quickUrl, setQuickUrl] = useState('');
  const [quickSchedule, setQuickSchedule] = useState('0 9 * * *');
  const [quickAlertEmail, setQuickAlertEmail] = useState(true);
  const [quickAuthorized, setQuickAuthorized] = useState(true);
  const [firstSiteUrl, setFirstSiteUrl] = useState('');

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
  const [stagingAuthPid, setStagingAuthPid] = useState<string | null>(null);
  const [stagingHeaderKey, setStagingHeaderKey] = useState('');
  const [stagingHeaderVal, setStagingHeaderVal] = useState('');
  const [stagingCookieName, setStagingCookieName] = useState('');
  const [stagingCookieVal, setStagingCookieVal] = useState('');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('lg_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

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
      setActiveWs((prev) =>
        prev && me.memberships.some((m) => m.id === prev) ? prev : (me.memberships[0]?.id ?? ''),
      );
    } catch {
      setUser(null);
    }
  }, []);

  const loadWorkspaceData = useCallback(async (wid: string) => {
    if (!wid) return;
    setWsLoading(true);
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
        setTargetPid((prev) => prev || p[0]!.id);
        setHookPid((prev) => prev || p[0]!.id);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace data.');
    } finally {
      setWsLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const timer = setTimeout(() => {
      if (mounted) setServerWaking(true);
    }, 1500);
    void fetch(`${API_ORIGIN}/healthz`)
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        if (mounted) setServerWaking(false);
      });
    void loadMe();
    void api
      .request<{ google: boolean }>('/v1/auth/providers')
      .then((res) => setGoogleEnabled(res.google))
      .catch(() => {});
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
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

    if (params.get('billing') === 'success') {
      setTab('billing');
      setInfo('Payment completed! Plan updates apply automatically once webhook confirmation arrives.');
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
    const baseTitle =
      'LayoutGuard AI (Layout Guard AI) — Automated Visual Regression Testing & Website Layout Monitoring';
    if (legalPath) {
      const labels: Record<LegalRoutePath, string> = {
        '/terms': 'Terms of Service — LayoutGuard AI',
        '/privacy': 'Privacy Policy — LayoutGuard AI',
        '/refund-policy': 'Refund & Cancellation Policy — LayoutGuard AI',
        '/contact': 'Contact & Support — LayoutGuard AI',
      };
      document.title = labels[legalPath];
    } else if (user) {
      document.title = 'Dashboard — LayoutGuard AI';
    } else {
      document.title = baseTitle;
    }
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) {
      const canonicalHref = legalPath
        ? `https://layoutguard-ai.vercel.app${legalPath}`
        : 'https://layoutguard-ai.vercel.app/';
      canonical.setAttribute('href', canonicalHref);
    }
  }, [legalPath, user]);

  useEffect(() => {
    const handlePop = () => {
      const p = window.location.pathname;
      setLegalPath(isLegalRoute(p) ? p : null);
    };
    window.addEventListener('popstate', handlePop);
    return () => window.removeEventListener('popstate', handlePop);
  }, []);

  function navigateLegal(path: LegalRoutePath) {
    window.history.pushState({}, '', path);
    setLegalPath(path);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function backFromLegal() {
    window.history.pushState({}, '', '/');
    setLegalPath(null);
  }

  useEffect(() => {
    if (activeWs) void loadWorkspaceData(activeWs);
  }, [activeWs, loadWorkspaceData]);

  useEffect(() => {
    if (!activeWs) return;
    const hasPending = runs.some((r) => r.status === 'queued' || r.status === 'running');
    if (!hasPending) return;
    let polls = 0;
    const timer = setInterval(() => {
      polls += 1;
      if (polls > 30) {
        clearInterval(timer);
        return;
      }
      void Promise.all([
        api.request<CheckRunItem[]>(`/v1/workspaces/${activeWs}/check-runs`),
        api.request<IncidentItem[]>(`/v1/workspaces/${activeWs}/incidents`),
        api.request<PageItem[]>(`/v1/workspaces/${activeWs}/pages`),
      ])
        .then(([r, inc, pg]) => {
          setRuns(r);
          setIncidents(inc);
          setPages(pg);
        })
        .catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [activeWs, runs]);

  function selectTab(nextTab: TabKey) {
    setError(null);
    setInfo(null);
    setTab(nextTab);
  }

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

  async function handleDemoLogin() {
    if (!DEMO_EMAIL || !DEMO_PASSWORD) return;
    setError(null);
    setInfo(null);
    setDemoBusy(true);
    try {
      const res = await api.request<{
        user: { id: string; email: string; displayName: string };
        csrfToken: string;
      }>('/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }),
      });
      api.setCsrfToken(res.csrfToken);
      setUser(res.user);
      setShowAuth(false);
      await loadMe();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Demo login failed — backend may be waking up, please retry.');
    } finally {
      setDemoBusy(false);
    }
  }

  async function handleLogout() {
    setLogoutBusy(true);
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
      setLogoutBusy(false);
    }
  }

  async function setupQuickWebsite(
    wid: string,
    urlInput: string,
    scheduleCron: string,
    sendAlerts: boolean,
  ): Promise<void> {
    const parsed = new URL(urlInput.trim());
    const origin = parsed.origin;
    const hostLabel = parsed.hostname.replace(/^www\./, '');

    const existingProjects = await api.request<ProjectItem[]>(`/v1/workspaces/${wid}/projects`);
    let projectId = existingProjects.find((p) => p.site_origin === origin)?.id;
    if (!projectId) {
      const createdProj = await api.request<{ id: string }>(`/v1/workspaces/${wid}/projects`, {
        method: 'POST',
        body: JSON.stringify({ name: hostLabel, siteOrigin: origin }),
      });
      projectId = createdProj.id;
    }

    const createdPage = await api.request<{ id: string }>(
      `/v1/workspaces/${wid}/projects/${projectId}/pages`,
      {
        method: 'POST',
        body: JSON.stringify({
          url: parsed.toString(),
          authorizedTarget: true,
          thresholdPct: 0.5,
        }),
      },
    );

    if (scheduleCron && scheduleCron !== '0 9 * * *') {
      await api
        .request(`/v1/workspaces/${wid}/pages/${createdPage.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ scheduleCron }),
        })
        .catch(() => {});
    }

    if (sendAlerts && user?.email) {
      const existingChannels = await api.request<ChannelItem[]>(`/v1/workspaces/${wid}/channels`);
      if (!existingChannels.some((c) => c.kind === 'email')) {
        await api
          .request(`/v1/workspaces/${wid}/channels`, {
            method: 'POST',
            body: JSON.stringify({
              kind: 'email',
              name: 'Account Email Alerts',
              email: user.email,
            }),
          })
          .catch(() => {});
      }
    }
  }

  async function handleCreateWorkspace(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const finalSlug = wsSlug.trim() || slugifyWorkspaceName(wsName) || `ws-${Date.now()}`;
      const ws = await api.request<{ id: string }>('/v1/workspaces', {
        method: 'POST',
        body: JSON.stringify({ name: wsName.trim(), slug: finalSlug }),
      });
      if (firstSiteUrl.trim()) {
        await setupQuickWebsite(ws.id, firstSiteUrl, quickSchedule, true);
        setFirstSiteUrl('');
        setInfo('Workspace created and first baseline scan queued!');
      } else {
        setInfo('Workspace created! Paste a website URL below to start monitoring.');
      }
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

  async function handleQuickMonitor(e: FormEvent) {
    e.preventDefault();
    if (!activeWs || !quickAuthorized) return;
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      await setupQuickWebsite(activeWs, quickUrl, quickSchedule, quickAlertEmail);
      setQuickUrl('');
      setShowQuickMonitor(false);
      setInfo('Website added and first Desktop + Mobile scan queued! Results will appear below.');
      await loadWorkspaceData(activeWs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to start website monitoring');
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
    setLoadingDiff(true);
    setSelectedRunId(runId);
    setTab('runs');
    try {
      const d = await api.request<VisualDiffItem[]>(`/v1/workspaces/${activeWs}/check-runs/${runId}/diffs`);
      setDiffs(d);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load visual diff artifacts.');
    } finally {
      setLoadingDiff(false);
    }
  }

  async function handleIncidentAction(
    incident: IncidentItem,
    action: 'ack' | 'mark-fixed' | 'approve-baseline',
  ) {
    if (!activeWs) return;
    const key = `inc:${incident.id}:${action}`;
    setError(null);
    setActionKey(key);
    try {
      const body =
        action === 'approve-baseline'
          ? JSON.stringify({ runId: incident.latest_run_id, viewports: ['desktop', 'mobile'] })
          : undefined;
      await api.request(`/v1/workspaces/${activeWs}/incidents/${incident.id}/${action}`, {
        method: 'POST',
        ...(body ? { body } : {}),
      });
      setInfo(
        action === 'approve-baseline'
          ? 'Approved as new baseline!'
          : action === 'mark-fixed'
            ? 'Incident marked as resolved.'
            : 'Incident acknowledged.',
      );
      await loadWorkspaceData(activeWs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to update incident.');
    } finally {
      setActionKey(null);
    }
  }

  async function handleCreateReport(projectId: string) {
    if (!activeWs) return;
    const key = `report:${projectId}`;
    setError(null);
    setActionKey(key);
    try {
      const res = await api.request<{ shareToken: string }>(`/v1/workspaces/${activeWs}/reports`, {
        method: 'POST',
        body: JSON.stringify({ projectId, days: 30 }),
      });
      const publicBase = API_ORIGIN || window.location.origin;
      setReportLink(`${publicBase}/r/${res.shareToken}`);
      setInfo('Shareable client QA report link created.');
      setTab('settings');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to generate client QA report.');
    } finally {
      setActionKey(null);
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

  if (legalPath) {
    return (
      <LegalPage
        path={legalPath}
        onNavigate={navigateLegal}
        onBackHome={backFromLegal}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  if (!user) {
    if (!showAuth) {
      return (
        <>
          <TopProgressBar active={demoBusy || serverWaking} />
          <LandingPage
            api={api}
            onOpenAuth={(mode) => {
              setError(null);
              setInfo(null);
              setAuthMode(mode);
              setShowAuth(true);
            }}
            onOpenLegal={navigateLegal}
            onDemoLogin={DEMO_EMAIL && DEMO_PASSWORD ? () => void handleDemoLogin() : undefined}
            demoBusy={demoBusy}
            demoError={error}
            serverWaking={serverWaking}
            theme={theme}
            onToggleTheme={toggleTheme}
          />
        </>
      );
    }

    return (
      <div className="auth-shell">
        <TopProgressBar active={busy || demoBusy || serverWaking} />
        <div className="auth-card">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 18 }}>
            <button type="button" className="ghost sm" onClick={() => setShowAuth(false)}>
              ← Back to Home
            </button>
            <button
              type="button"
              className="lg-theme-toggle"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              title={theme === 'dark' ? 'Switch to Crisp White' : 'Switch to Obsidian Dark'}
            >
              {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>
          </div>
          {serverWaking && (
            <ScanRadarLoader
              title="Connecting to backend server…"
              subtitle="Free tier wakes from sleep in ~15–30 seconds."
              badgeText="WARMING UP"
            />
          )}
          <div className="brand" style={{ marginBottom: 6 }}>
            <span className="brand-mark">
              <BrandLogoMark />
            </span>
            <span>LayoutGuard</span>
          </div>
          <p style={{ color: 'var(--text-secondary)', fontSize: 13.5, margin: '0 0 18px' }}>
            Sign in or create your agency visual QA workspace.
          </p>

          <div className="segmented" role="tablist" aria-label="Authentication mode">
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'login'}
              className={authMode === 'login' ? 'active' : ''}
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
              role="tab"
              aria-selected={authMode === 'signup'}
              className={authMode === 'signup' ? 'active' : ''}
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
                  window.location.href = `${API_ORIGIN}/v1/auth/google`;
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
                <div style={{ marginTop: 8, fontSize: 12.5, opacity: 0.9 }}>
                  Using the public demo? Free Resend test mode only delivers to verified owner addresses — use{' '}
                  <strong>Continue with Google</strong> or <strong>1-Click Live Demo</strong> for instant access.
                </div>
              </div>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={async () => {
                  setError(null);
                  setInfo(null);
                  setBusy(true);
                  try {
                    await api.request('/v1/auth/resend-verification', {
                      method: 'POST',
                      body: JSON.stringify({ email }),
                    });
                    setInfo(`If ${email} is awaiting verification, a new link has been sent.`);
                  } catch (err: unknown) {
                    setError(err instanceof Error ? err.message : 'Unable to resend verification email');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? 'Sending…' : 'Resend Verification Email'}
              </button>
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
            <form onSubmit={(e) => void handleAuth(e)} style={{ display: 'grid', gap: 12 }}>
              {authMode === 'forgot' ? (
                <>
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                    Enter your account email and we will send you a password reset link.
                  </div>
                  <div>
                    <label htmlFor="auth-forgot-email" className="field-label">
                      Work Email
                    </label>
                    <input
                      id="auth-forgot-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      style={{ width: '100%' }}
                      placeholder="you@agency.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </div>
                </>
              ) : authMode === 'reset' ? (
                <>
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>Choose a new password for your account.</div>
                  <div>
                    <label htmlFor="auth-reset-password" className="field-label">
                      New Password
                    </label>
                    <input
                      id="auth-reset-password"
                      name="newPassword"
                      type="password"
                      autoComplete="new-password"
                      style={{ width: '100%' }}
                      placeholder="Min 10 characters"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      required
                    />
                  </div>
                </>
              ) : (
                <>
                  {authMode === 'signup' && (
                    <div>
                      <label htmlFor="auth-display-name" className="field-label">
                        Full Name
                      </label>
                      <input
                        id="auth-display-name"
                        name="displayName"
                        autoComplete="name"
                        style={{ width: '100%' }}
                        placeholder="Alex Morgan"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        required
                      />
                    </div>
                  )}
                  <div>
                    <label htmlFor="auth-email" className="field-label">
                      Work Email
                    </label>
                    <input
                      id="auth-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      style={{ width: '100%' }}
                      placeholder="you@agency.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="auth-password" className="field-label">
                      Password
                    </label>
                    <input
                      id="auth-password"
                      name="password"
                      type="password"
                      autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                      style={{ width: '100%' }}
                      placeholder="Password (min 10 chars)"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                  </div>
                </>
              )}
              <button type="submit" className="primary" disabled={busy}>
                <ButtonLoader
                  loading={busy}
                  loadingLabel={
                    authMode === 'signup'
                      ? 'Creating account…'
                      : authMode === 'forgot'
                        ? 'Sending link…'
                        : authMode === 'reset'
                          ? 'Updating password…'
                          : 'Signing in…'
                  }
                >
                  {authMode === 'signup'
                    ? 'Create Account'
                    : authMode === 'forgot'
                      ? 'Send Reset Link'
                      : authMode === 'reset'
                        ? 'Update Password'
                        : 'Sign In'}
                </ButtonLoader>
              </button>
            </form>
          )}
          {authMode === 'login' && (
            <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
              {DEMO_EMAIL && DEMO_PASSWORD && (
                <button
                  type="button"
                  className="secondary"
                  disabled={demoBusy || busy}
                  style={{ width: '100%', fontWeight: 600 }}
                  onClick={() => void handleDemoLogin()}
                >
                  <ButtonLoader loading={demoBusy} loadingLabel="Opening Live Demo…">
                    <PlayIcon />
                    <span>1-Click Live Demo Sign In</span>
                  </ButtonLoader>
                </button>
              )}
              <div style={{ textAlign: 'right' }}>
                <button
                  type="button"
                  className="ghost sm"
                  onClick={() => {
                    setError(null);
                    setInfo(null);
                    setAuthMode('forgot');
                  }}
                >
                  Forgot password?
                </button>
              </div>
            </div>
          )}
          {error && <div className="lg-alert danger" style={{ marginTop: 12 }}>{error}</div>}
          {info && <div className="lg-alert ok" style={{ marginTop: 12 }}>{info}</div>}
        </div>
      </div>
    );
  }

  const activeWorkspace = workspaces.find((w) => w.id === activeWs);
  const openIncidentsCount = incidents.filter((i) => i.status === 'open' || i.status === 'acknowledged').length;
  const aiSkippedCount = runs.filter((r) => !r.ai_called && r.status === 'passed').length;

  const navItems: Array<{ key: TabKey; label: string; icon: ReactNode; count?: number }> = [
    { key: 'overview', label: 'Overview & Sites', icon: <HomeGridIcon />, count: pages.length },
    { key: 'runs', label: 'Check Runs & Diffs', icon: <ActivityIcon />, count: runs.length },
    { key: 'incidents', label: 'Incidents & Alerts', icon: <AlertIcon />, count: openIncidentsCount },
    { key: 'settings', label: 'Webhooks, Reports & Settings', icon: <SettingsIcon /> },
  ];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand" style={{ padding: '4px 6px' }}>
          <span className="brand-mark">
            <BrandLogoMark />
          </span>
          <span>LayoutGuard</span>
        </div>

        <select
          id="workspace-selector"
          name="workspaceId"
          value={activeWs}
          onChange={(e) => setActiveWs(e.target.value)}
          aria-label="Workspace selector"
          style={{ width: '100%', fontSize: 13 }}
        >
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
              onClick={() => selectTab(item.key)}
            >
              <span className="nav-item-label">
                {item.icon}
                <span>{item.label}</span>
              </span>
              {item.count !== undefined && <span className="badge">{item.count}</span>}
            </button>
          ))}
        </nav>

        <div style={{ marginTop: 'auto', paddingTop: 14, borderTop: '1px solid var(--border)', fontSize: 12.5 }}>
          <button
            type="button"
            className="lg-theme-toggle"
            style={{ width: '100%', marginBottom: 12 }}
            onClick={toggleTheme}
          >
            {theme === 'dark' ? (
              <>
                <SunIcon />
                <span>White Theme</span>
              </>
            ) : (
              <>
                <MoonIcon />
                <span>Obsidian Theme</span>
              </>
            )}
          </button>
          <div style={{ fontWeight: 600 }}>{user.displayName}</div>
          <div style={{ color: 'var(--muted)', marginBottom: 10 }}>{user.email}</div>
          <button
            type="button"
            className="secondary sm"
            style={{ width: '100%' }}
            disabled={logoutBusy}
            onClick={() => void handleLogout()}
          >
            <ButtonLoader loading={logoutBusy} loadingLabel="Signing out…">
              <LogOutIcon />
              <span>Sign out</span>
            </ButtonLoader>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <TopProgressBar active={wsLoading || loadingDiff || busy || actionKey !== null} />
        <header className="topbar">
          <div>
            <strong style={{ fontSize: 16 }}>
              {tab === 'billing' ? 'Billing & Plan' : (navItems.find((n) => n.key === tab)?.label ?? 'Dashboard')}
            </strong>
            {activeWorkspace && (
              <span className="badge indigo" style={{ marginLeft: 10 }}>
                {activeWorkspace.plan} • {activeWorkspace.role}
              </span>
            )}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className={tab === 'billing' ? 'secondary sm nav-item active' : 'secondary sm'}
              style={{ width: 'auto' }}
              onClick={() => selectTab('billing')}
            >
              <CreditCardIcon />
              <span>Billing &amp; Plan</span>
            </button>
            <button
              type="button"
              className="primary sm"
              onClick={() => {
                setTab('overview');
                setShowQuickMonitor(true);
              }}
            >
              + Monitor Website
            </button>
          </div>
        </header>

        <main className="content">
          {error && (
            <div className="lg-alert danger row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
              <span>{error}</span>
              <button type="button" className="secondary sm" onClick={() => setError(null)}>
                Dismiss
              </button>
            </div>
          )}
          {info && (
            <div className="lg-alert ok row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
              <span>{info}</span>
              <button type="button" className="secondary sm" onClick={() => setInfo(null)}>
                Dismiss
              </button>
            </div>
          )}

          {wsLoading && projects.length === 0 && runs.length === 0 ? (
            <DashboardSkeleton />
          ) : workspaces.length === 0 ? (
            <div className="card" style={{ maxWidth: 620 }}>
              <h3 style={{ marginTop: 0 }}>Welcome! Set up your monitoring in 1 step</h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: 13.5, marginTop: 0 }}>
                Enter your company or project name and optionally paste the first website URL you want to monitor.
              </p>
              <form onSubmit={(e) => void handleCreateWorkspace(e)} style={{ display: 'grid', gap: 12 }}>
                <div className="row">
                  <input
                    style={{ flex: 1, minWidth: 200 }}
                    placeholder="Company or Agency Name (e.g. Acme Studio)"
                    value={wsName}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      setWsName(nextName);
                      setWsSlug(slugifyWorkspaceName(nextName));
                    }}
                    required
                  />
                  <input
                    style={{ width: 180 }}
                    placeholder="workspace-url-id"
                    value={wsSlug}
                    onChange={(e) => setWsSlug(e.target.value)}
                    required
                  />
                </div>
                <input
                  type="url"
                  placeholder="First website URL to scan now (optional, e.g. https://mysite.com)"
                  value={firstSiteUrl}
                  onChange={(e) => setFirstSiteUrl(e.target.value)}
                />
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button type="submit" className="primary" disabled={busy}>
                    <ButtonLoader
                      loading={busy}
                      loadingLabel={firstSiteUrl.trim() ? 'Creating & scanning…' : 'Creating workspace…'}
                    >
                      {firstSiteUrl.trim() ? 'Create Workspace & Scan Site' : 'Create Workspace'}
                    </ButtonLoader>
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <>
              {tab === 'overview' && (
                <>
                  {(pages.length === 0 || showQuickMonitor) && (
                    <div className="card" style={{ marginBottom: 20, borderColor: 'var(--accent)' }}>
                      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <h3 style={{ margin: 0 }}>
                          {pages.length === 0
                            ? 'Quick Start: Monitor Your First Website in 30 Seconds'
                            : 'Quick Add Website to Monitor'}
                        </h3>
                        {pages.length > 0 && (
                          <button
                            type="button"
                            className="secondary sm"
                            onClick={() => setShowQuickMonitor(false)}
                          >
                            Close
                          </button>
                        )}
                      </div>
                      <p style={{ fontSize: 13.5, color: 'var(--text-secondary)', marginTop: 0 }}>
                        Paste any page URL below. We automatically create the project, capture Desktop + Mobile
                        baselines, and connect alerts—no CSS selectors or cron syntax needed.
                      </p>
                      <form onSubmit={(e) => void handleQuickMonitor(e)} style={{ display: 'grid', gap: 12 }}>
                        <div className="row">
                          <input
                            type="url"
                            style={{ flex: 1, minWidth: 250 }}
                            placeholder="https://your-website.com/pricing"
                            value={quickUrl}
                            onChange={(e) => setQuickUrl(e.target.value)}
                            required
                          />
                          <select
                            aria-label="Check frequency"
                            value={quickSchedule}
                            onChange={(e) => setQuickSchedule(e.target.value)}
                          >
                            <option value="0 9 * * *">Check Daily (9:00 AM)</option>
                            <option value="0 */6 * * *">Check Every 6 Hours (Paid)</option>
                            <option value="0 * * * *">Check Every Hour (Paid)</option>
                          </select>
                        </div>
                        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
                            <label className="row" style={{ gap: 6, fontSize: 13 }}>
                              <input
                                type="checkbox"
                                checked={quickAlertEmail}
                                onChange={(e) => setQuickAlertEmail(e.target.checked)}
                              />
                              <span>Email alerts to {user.email}</span>
                            </label>
                            <label className="row" style={{ gap: 6, fontSize: 13 }}>
                              <input
                                type="checkbox"
                                checked={quickAuthorized}
                                onChange={(e) => setQuickAuthorized(e.target.checked)}
                                required
                              />
                              <span>I own or am authorized to monitor this site</span>
                            </label>
                          </div>
                          <button type="submit" className="primary" disabled={busy || !quickAuthorized}>
                            <ButtonLoader loading={busy} loadingLabel="Starting scan…">
                              Start Monitoring &amp; Scan Now
                            </ButtonLoader>
                          </button>
                        </div>
                      </form>
                    </div>
                  )}

                  {pages.length > 0 && (
                    <div className="card" style={{ marginBottom: 18, padding: '12px 16px' }}>
                      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                        <div className="row" style={{ gap: 14, flexWrap: 'wrap', fontSize: 13 }}>
                          <span>{pages.length > 0 ? '✅' : '1️⃣'} Site Added ({pages.length})</span>
                          <span>{runs.length > 0 ? '✅' : '⏳'} Baseline Scanned ({runs.length})</span>
                          <span>{channels.length > 0 ? '✅' : '3️⃣'} Alerts Connected ({channels.length})</span>
                        </div>
                        {channels.length === 0 && (
                          <button type="button" className="secondary sm" onClick={() => setTab('incidents')}>
                            Connect Email / Slack Alerts →
                          </button>
                        )}
                      </div>
                    </div>
                  )}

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

                  <div className="card" style={{ marginBottom: 18 }}>
                    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                      <h3 style={{ margin: 0 }}>Monitored Websites ({pages.length})</h3>
                      <button
                        type="button"
                        className="secondary sm"
                        onClick={() => setShowQuickMonitor(true)}
                      >
                        + Add URL
                      </button>
                    </div>
                    {pages.length === 0 ? (
                      <p style={{ color: 'var(--muted)', fontSize: 13.5, margin: 0 }}>
                        No sites monitored yet. Paste any URL in the box above to run your first Desktop &amp; Mobile scan.
                      </p>
                    ) : (
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Website URL</th>
                              <th>Diff Threshold</th>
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
                                    </div>
                                  )}
                                </td>
                                <td>{pg.threshold_pct}%</td>
                                <td><span className={`badge ${pg.enabled ? 'ok' : ''}`}>{pg.enabled ? 'active' : 'paused'}</span></td>
                                <td className="row">
                                  <button
                                    type="button"
                                    className="primary sm"
                                    disabled={actionKey === `run:${pg.id}`}
                                    onClick={async () => {
                                      setError(null);
                                      setActionKey(`run:${pg.id}`);
                                      try {
                                        await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}/checks`, { method: 'POST' });
                                        setInfo(`Check queued for ${pg.url}`);
                                        await loadWorkspaceData(activeWs);
                                      } catch (err: unknown) {
                                        setError(err instanceof Error ? err.message : 'Unable to queue page check.');
                                      } finally {
                                        setActionKey(null);
                                      }
                                    }}
                                  >
                                    <ButtonLoader loading={actionKey === `run:${pg.id}`} loadingLabel="Queuing…">
                                      Run Check
                                    </ButtonLoader>
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary sm"
                                    disabled={actionKey === `toggle:${pg.id}`}
                                    onClick={async () => {
                                      setError(null);
                                      setActionKey(`toggle:${pg.id}`);
                                      try {
                                        await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}`, {
                                          method: 'PATCH',
                                          body: JSON.stringify({ enabled: !pg.enabled }),
                                        });
                                        await loadWorkspaceData(activeWs);
                                      } catch (err: unknown) {
                                        setError(err instanceof Error ? err.message : 'Unable to update page status.');
                                      } finally {
                                        setActionKey(null);
                                      }
                                    }}
                                  >
                                    <ButtonLoader loading={actionKey === `toggle:${pg.id}`} loadingLabel="Updating…">
                                      {pg.enabled ? 'Pause' : 'Resume'}
                                    </ButtonLoader>
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary sm"
                                    disabled={actionKey === `del:${pg.id}`}
                                    onClick={async () => {
                                      setError(null);
                                      setActionKey(`del:${pg.id}`);
                                      try {
                                        await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}`, { method: 'DELETE' });
                                        setInfo(`Deleted ${pg.url}`);
                                        await loadWorkspaceData(activeWs);
                                      } catch (err: unknown) {
                                        setError(err instanceof Error ? err.message : 'Unable to delete monitored page.');
                                      } finally {
                                        setActionKey(null);
                                      }
                                    }}
                                  >
                                    <ButtonLoader loading={actionKey === `del:${pg.id}`} loadingLabel="Deleting…">
                                      Delete
                                    </ButtonLoader>
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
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
                          {runs.slice(0, 6).map((r) => {
                            const st = formatRunStatus(r.status);
                            return (
                              <tr key={r.id}>
                                <td>
                                  <span className={`badge ${st.tone}`}>
                                    {st.label}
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
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <details className="lg-disclosure">
                    <summary>Advanced: Client Projects ({projects.length}), Sitemap Import, Staging Auth &amp; Noise Masks</summary>
                    <div style={{ marginTop: 18 }}>
                  <div className="card" style={{ marginBottom: 18 }}>
                    <h3 style={{ marginTop: 0 }}>Client Projects ({projects.length})</h3>
                    <form onSubmit={(e) => void handleCreateProject(e)} className="row" style={{ marginBottom: 16 }}>
                      <input placeholder="Client / Project name" value={projName} onChange={(e) => setProjName(e.target.value)} required />
                      <input placeholder="https://client.example" value={projOrigin} onChange={(e) => setProjOrigin(e.target.value)} required />
                      <button type="submit" className="primary" disabled={busy}>
                        <ButtonLoader loading={busy} loadingLabel="Adding…">
                          Add Project
                        </ButtonLoader>
                      </button>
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
                                  disabled={actionKey === `runAll:${p.id}`}
                                  onClick={async () => {
                                    setError(null);
                                    setActionKey(`runAll:${p.id}`);
                                    try {
                                      const res = await api.request<{ queued: number }>(
                                        `/v1/workspaces/${activeWs}/projects/${p.id}/run-all`,
                                        { method: 'POST' },
                                      );
                                      setInfo(`Queued ${res.queued} checks for ${p.name}.`);
                                      await loadWorkspaceData(activeWs);
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Unable to queue project checks.');
                                    } finally {
                                      setActionKey(null);
                                    }
                                  }}
                                >
                                  <ButtonLoader loading={actionKey === `runAll:${p.id}`} loadingLabel="Queuing…">
                                    Run All Pages
                                  </ButtonLoader>
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  disabled={actionKey === `report:${p.id}`}
                                  onClick={() => void handleCreateReport(p.id)}
                                >
                                  <ButtonLoader loading={actionKey === `report:${p.id}`} loadingLabel="Generating…">
                                    Share Report
                                  </ButtonLoader>
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  onClick={() => {
                                    setStagingAuthPid(stagingAuthPid === p.id ? null : p.id);
                                    setStagingHeaderKey('');
                                    setStagingHeaderVal('');
                                    setStagingCookieName('');
                                    setStagingCookieVal('');
                                  }}
                                >
                                  Staging Auth
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  disabled={actionKey === `hosts:${p.id}`}
                                  onClick={async () => {
                                    const raw = window.prompt(
                                      'Ignored third-party hosts (comma-separated):',
                                      (p.ignore_hosts ?? []).join(', '),
                                    );
                                    if (raw === null) return;
                                    setError(null);
                                    setActionKey(`hosts:${p.id}`);
                                    try {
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
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Unable to update ignored hosts.');
                                    } finally {
                                      setActionKey(null);
                                    }
                                  }}
                                >
                                  <ButtonLoader loading={actionKey === `hosts:${p.id}`} loadingLabel="Saving…">
                                    Ignore Hosts
                                  </ButtonLoader>
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  disabled={actionKey === `archive:${p.id}`}
                                  onClick={async () => {
                                    setError(null);
                                    setActionKey(`archive:${p.id}`);
                                    try {
                                      await api.request(`/v1/workspaces/${activeWs}/projects/${p.id}`, {
                                        method: 'PATCH',
                                        body: JSON.stringify({ archived: true }),
                                      });
                                      setInfo(`Archived ${p.name}.`);
                                      await loadWorkspaceData(activeWs);
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Unable to archive project.');
                                    } finally {
                                      setActionKey(null);
                                    }
                                  }}
                                >
                                  <ButtonLoader loading={actionKey === `archive:${p.id}`} loadingLabel="Archiving…">
                                    Archive
                                  </ButtonLoader>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {stagingAuthPid && (
                      <div className="card" style={{ marginTop: 14, background: 'var(--bg-subtle)' }}>
                        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                          <strong>
                            Encrypted Staging Auth ({projects.find((pr) => pr.id === stagingAuthPid)?.name ?? 'Project'})
                          </strong>
                          <button type="button" className="secondary sm" onClick={() => setStagingAuthPid(null)}>
                            Close
                          </button>
                        </div>
                        <p style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 0 }}>
                          Credentials are AES-256-GCM encrypted at rest and sent strictly to this project&apos;s site
                          origin only.
                        </p>
                        <form
                          style={{ display: 'grid', gap: 12 }}
                          onSubmit={async (e) => {
                            e.preventDefault();
                            setError(null);
                            setActionKey(`authSave:${stagingAuthPid}`);
                            try {
                              const payload: {
                                authHeaders?: Record<string, string>;
                                authCookies?: Array<{ name: string; value: string; path?: string }>;
                              } = {};
                              if (stagingHeaderKey.trim() && stagingHeaderVal.trim()) {
                                payload.authHeaders = { [stagingHeaderKey.trim()]: stagingHeaderVal.trim() };
                              }
                              if (stagingCookieName.trim() && stagingCookieVal.trim()) {
                                payload.authCookies = [
                                  { name: stagingCookieName.trim(), value: stagingCookieVal.trim(), path: '/' },
                                ];
                              }
                              await api.request(`/v1/workspaces/${activeWs}/projects/${stagingAuthPid}`, {
                                method: 'PATCH',
                                body: JSON.stringify(payload),
                              });
                              setInfo('Encrypted staging credentials saved for this project.');
                              setStagingAuthPid(null);
                            } catch (err: unknown) {
                              setError(
                                err instanceof Error ? err.message : 'Unable to save staging credentials.',
                              );
                            } finally {
                              setActionKey(null);
                            }
                          }}
                        >
                          <div className="grid-2">
                            <div>
                              <label htmlFor="staging-header-key" className="field-label">
                                Header Name
                              </label>
                              <input
                                id="staging-header-key"
                                name="stagingHeaderKey"
                                style={{ width: '100%' }}
                                placeholder="e.g. Authorization"
                                value={stagingHeaderKey}
                                onChange={(e) => setStagingHeaderKey(e.target.value)}
                              />
                            </div>
                            <div>
                              <label htmlFor="staging-header-val" className="field-label">
                                Header Value
                              </label>
                              <input
                                id="staging-header-val"
                                name="stagingHeaderVal"
                                style={{ width: '100%' }}
                                placeholder="e.g. Bearer staging_token"
                                value={stagingHeaderVal}
                                onChange={(e) => setStagingHeaderVal(e.target.value)}
                              />
                            </div>
                            <div>
                              <label htmlFor="staging-cookie-name" className="field-label">
                                Cookie Name (optional)
                              </label>
                              <input
                                id="staging-cookie-name"
                                name="stagingCookieName"
                                style={{ width: '100%' }}
                                placeholder="e.g. preview_bypass"
                                value={stagingCookieName}
                                onChange={(e) => setStagingCookieName(e.target.value)}
                              />
                            </div>
                            <div>
                              <label htmlFor="staging-cookie-val" className="field-label">
                                Cookie Value (optional)
                              </label>
                              <input
                                id="staging-cookie-val"
                                name="stagingCookieVal"
                                style={{ width: '100%' }}
                                placeholder="Cookie secret value"
                                value={stagingCookieVal}
                                onChange={(e) => setStagingCookieVal(e.target.value)}
                              />
                            </div>
                          </div>
                          <div className="row" style={{ justifyContent: 'flex-end' }}>
                            <button type="submit" className="primary sm" disabled={actionKey === `authSave:${stagingAuthPid}`}>
                              <ButtonLoader loading={actionKey === `authSave:${stagingAuthPid}`} loadingLabel="Encrypting…">
                                Save Staging Auth
                              </ButtonLoader>
                            </button>
                          </div>
                        </form>
                      </div>
                    )}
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
                      <button type="submit" className="primary" disabled={busy}>
                        <ButtonLoader loading={busy} loadingLabel="Importing sitemap…">
                          Import up to 25 Pages
                        </ButtonLoader>
                      </button>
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
                        <button type="submit" className="primary" disabled={busy}>
                          <ButtonLoader loading={busy} loadingLabel="Adding & capturing…">
                            Add &amp; Capture Baseline
                          </ButtonLoader>
                        </button>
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
                                  disabled={actionKey === `run:${pg.id}`}
                                  onClick={async () => {
                                    setError(null);
                                    setActionKey(`run:${pg.id}`);
                                    try {
                                      await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}/checks`, { method: 'POST' });
                                      setInfo(`Check queued for ${pg.url}`);
                                      await loadWorkspaceData(activeWs);
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Unable to queue page check.');
                                    } finally {
                                      setActionKey(null);
                                    }
                                  }}
                                >
                                  <ButtonLoader loading={actionKey === `run:${pg.id}`} loadingLabel="Queuing…">
                                    Run Check
                                  </ButtonLoader>
                                </button>
                                <button
                                  type="button"
                                  className="secondary sm"
                                  disabled={actionKey === `toggle:${pg.id}`}
                                  onClick={async () => {
                                    setError(null);
                                    setActionKey(`toggle:${pg.id}`);
                                    try {
                                      await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}`, {
                                        method: 'PATCH',
                                        body: JSON.stringify({ enabled: !pg.enabled }),
                                      });
                                      await loadWorkspaceData(activeWs);
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Unable to update page status.');
                                    } finally {
                                      setActionKey(null);
                                    }
                                  }}
                                >
                                  <ButtonLoader loading={actionKey === `toggle:${pg.id}`} loadingLabel="Updating…">
                                    {pg.enabled ? 'Pause' : 'Resume'}
                                  </ButtonLoader>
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
                                  disabled={actionKey === `del:${pg.id}`}
                                  onClick={async () => {
                                    setError(null);
                                    setActionKey(`del:${pg.id}`);
                                    try {
                                      await api.request(`/v1/workspaces/${activeWs}/pages/${pg.id}`, { method: 'DELETE' });
                                      setInfo(`Deleted ${pg.url}`);
                                      await loadWorkspaceData(activeWs);
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Unable to delete monitored page.');
                                    } finally {
                                      setActionKey(null);
                                    }
                                  }}
                                >
                                  <ButtonLoader loading={actionKey === `del:${pg.id}`} loadingLabel="Deleting…">
                                    Delete
                                  </ButtonLoader>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                    </div>
                  </details>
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
                          {runs.map((r) => {
                            const st = formatRunStatus(r.status);
                            return (
                              <tr key={r.id}>
                                <td>
                                  <span
                                    className={`badge ${st.tone}`}
                                    title={r.status === 'failed' ? humanizeRunFailureCode(r.failure_code) : undefined}
                                  >
                                    {st.label}
                                  </span>
                                  {r.status === 'failed' && r.failure_code && (
                                    <div style={{ fontSize: 11.5, color: 'var(--danger)', marginTop: 4 }}>
                                      {humanizeRunFailureCode(r.failure_code)}
                                    </div>
                                  )}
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
                            );
                          })}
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
                        runStatus={selectedRun?.status}
                        failureCode={selectedRun?.failure_code}
                        loading={loadingDiff}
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
                <>
                  <div className="card" style={{ marginBottom: 18 }}>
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
                            <button
                              type="button"
                              className="secondary sm"
                              disabled={actionKey === `inc:${inc.id}:ack`}
                              onClick={() => void handleIncidentAction(inc, 'ack')}
                            >
                              <ButtonLoader loading={actionKey === `inc:${inc.id}:ack`} loadingLabel="Saving…">
                                Acknowledge
                              </ButtonLoader>
                            </button>
                            <button
                              type="button"
                              className="secondary sm"
                              disabled={actionKey === `inc:${inc.id}:mark-fixed`}
                              onClick={() => void handleIncidentAction(inc, 'mark-fixed')}
                            >
                              <ButtonLoader loading={actionKey === `inc:${inc.id}:mark-fixed`} loadingLabel="Updating…">
                                Mark Fixed
                              </ButtonLoader>
                            </button>
                            <button
                              type="button"
                              className="primary sm"
                              disabled={actionKey === `inc:${inc.id}:approve-baseline`}
                              onClick={() => void handleIncidentAction(inc, 'approve-baseline')}
                            >
                              <ButtonLoader
                                loading={actionKey === `inc:${inc.id}:approve-baseline`}
                                loadingLabel="Approving…"
                              >
                                Approve New Baseline
                              </ButtonLoader>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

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
                    <button type="submit" className="primary" disabled={busy}>
                      <ButtonLoader loading={busy} loadingLabel="Saving channel…">
                        Add Channel
                      </ButtonLoader>
                    </button>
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
                                disabled={actionKey === `chanDel:${c.id}`}
                                onClick={async () => {
                                  setError(null);
                                  setActionKey(`chanDel:${c.id}`);
                                  try {
                                    await api.request(`/v1/workspaces/${activeWs}/channels/${c.id}`, { method: 'DELETE' });
                                    await loadWorkspaceData(activeWs);
                                  } catch (err: unknown) {
                                    setError(err instanceof Error ? err.message : 'Unable to remove alert channel');
                                  } finally {
                                    setActionKey(null);
                                  }
                                }}
                              >
                                <ButtonLoader loading={actionKey === `chanDel:${c.id}`} loadingLabel="Removing…">
                                  Remove
                                </ButtonLoader>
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

              {tab === 'settings' && (
                <div className="card" style={{ marginBottom: 18 }}>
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
                    <button type="submit" className="primary" disabled={busy}>
                      <ButtonLoader loading={busy} loadingLabel="Creating webhook…">
                        Create Webhook
                      </ButtonLoader>
                    </button>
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
                                disabled={actionKey === `hookRevoke:${w.id}`}
                                onClick={async () => {
                                  setError(null);
                                  setActionKey(`hookRevoke:${w.id}`);
                                  try {
                                    await api.request(`/v1/workspaces/${activeWs}/webhooks/${w.id}`, { method: 'DELETE' });
                                    await loadWorkspaceData(activeWs);
                                  } catch (err: unknown) {
                                    setError(err instanceof Error ? err.message : 'Unable to revoke webhook');
                                  } finally {
                                    setActionKey(null);
                                  }
                                }}
                              >
                                <ButtonLoader loading={actionKey === `hookRevoke:${w.id}`} loadingLabel="Revoking…">
                                  Revoke
                                </ButtonLoader>
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {tab === 'settings' && (
                <div className="card" style={{ marginBottom: 18 }}>
                  <h3 style={{ marginTop: 0 }}>White-Label Client QA Reports</h3>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                    Generate a redacted, printable client reliability report for any project from <strong>Overview &amp; Sites → Advanced</strong>.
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
                    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <h3 style={{ margin: 0 }}>Upgrade Plan (USD via Dodo Payments or INR via Razorpay)</h3>
                      {billing?.hasDodoCustomer && (
                        <button
                          type="button"
                          className="secondary sm"
                          disabled={actionKey === 'dodoPortal'}
                          onClick={async () => {
                            setError(null);
                            setActionKey('dodoPortal');
                            try {
                              const portal = await api.request<{ link: string }>(
                                `/v1/workspaces/${activeWs}/billing/dodo/portal`,
                                { method: 'POST' },
                              );
                              if (!portal.link.startsWith('https://')) {
                                throw new Error('Invalid billing portal URL returned');
                              }
                              window.location.href = portal.link;
                            } catch (err: unknown) {
                              setError(err instanceof Error ? err.message : 'Unable to open USD billing portal');
                            } finally {
                              setActionKey(null);
                            }
                          }}
                        >
                          <ButtonLoader loading={actionKey === 'dodoPortal'} loadingLabel="Opening portal…">
                            Manage USD Subscription (Billing Portal)
                          </ButtonLoader>
                        </button>
                      )}
                    </div>
                    {!billing?.razorpayConfigured && !billing?.dodoConfigured && (
                      <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 0 }}>
                        Plan upgrades via Dodo Payments (USD) and Razorpay (INR) are disabled in this demo sandbox.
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
                            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                              {p.key !== 'starter' && !isCurrent && (
                                <button
                                  type="button"
                                  className="primary sm"
                                  disabled={actionKey === `dodo:${p.key}` || !billing?.dodoConfigured}
                                  title={!billing?.dodoConfigured ? 'Dodo USD checkout not enabled on demo tier' : undefined}
                                  onClick={async () => {
                                    setError(null);
                                    setActionKey(`dodo:${p.key}`);
                                    try {
                                      const res = await api.request<{ sessionId: string; checkoutUrl: string }>(
                                        `/v1/workspaces/${activeWs}/billing/dodo/checkout`,
                                        { method: 'POST', body: JSON.stringify({ plan: p.key }) },
                                      );
                                      if (!res.checkoutUrl.startsWith('https://')) {
                                        throw new Error('Invalid Dodo checkout URL returned');
                                      }
                                      window.location.href = res.checkoutUrl;
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Unable to start Dodo checkout');
                                    } finally {
                                      setActionKey(null);
                                    }
                                  }}
                                >
                                  <ButtonLoader loading={actionKey === `dodo:${p.key}`} loadingLabel="Redirecting…">
                                    Pay in USD (Dodo Payments)
                                  </ButtonLoader>
                                </button>
                              )}
                              <button
                                type="button"
                                className="secondary sm"
                                disabled={busy || isCurrent || !billing?.razorpayConfigured}
                                title={!billing?.razorpayConfigured && !isCurrent ? 'Razorpay checkout not enabled on demo tier' : undefined}
                                onClick={() => {
                                  if (p.key !== 'starter') void handleRazorpayUpgrade(p.key);
                                }}
                              >
                                <ButtonLoader loading={busy} loadingLabel="Opening…">
                                  {isCurrent ? 'Current Plan' : 'Pay in INR (Razorpay Pass)'}
                                </ButtonLoader>
                              </button>
                              {p.key !== 'starter' && !isCurrent && (
                                <button
                                  type="button"
                                  className="secondary sm"
                                  disabled={actionKey === `sub:${p.key}` || !billing?.razorpayConfigured}
                                  title={!billing?.razorpayConfigured ? 'Monthly auto-billing not enabled on demo tier' : undefined}
                                  onClick={async () => {
                                    setError(null);
                                    setActionKey(`sub:${p.key}`);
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
                                    } finally {
                                      setActionKey(null);
                                    }
                                  }}
                                >
                                  <ButtonLoader loading={actionKey === `sub:${p.key}`} loadingLabel="Subscribing…">
                                    Subscribe Monthly
                                  </ButtonLoader>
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
                        setActionKey('billingProfile');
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
                        } finally {
                          setActionKey(null);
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
                      <button type="submit" className="secondary" disabled={actionKey === 'billingProfile'}>
                        <ButtonLoader loading={actionKey === 'billingProfile'} loadingLabel="Saving profile…">
                          Save Billing Profile
                        </ButtonLoader>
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
                        setActionKey('addMember');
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
                        } finally {
                          setActionKey(null);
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
                      <button type="submit" className="primary" disabled={actionKey === 'addMember'}>
                        <ButtonLoader loading={actionKey === 'addMember'} loadingLabel="Inviting…">
                          Add Member
                        </ButtonLoader>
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
                                  disabled={actionKey === `memberDel:${m.user_id}`}
                                  onClick={async () => {
                                    setError(null);
                                    setActionKey(`memberDel:${m.user_id}`);
                                    try {
                                      await api.request(`/v1/workspaces/${activeWs}/members/${m.user_id}`, {
                                        method: 'DELETE',
                                      });
                                      await loadWorkspaceData(activeWs);
                                    } catch (err: unknown) {
                                      setError(err instanceof Error ? err.message : 'Remove failed');
                                    } finally {
                                      setActionKey(null);
                                    }
                                  }}
                                >
                                  <ButtonLoader loading={actionKey === `memberDel:${m.user_id}`} loadingLabel="Removing…">
                                    Remove
                                  </ButtonLoader>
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
