export interface BillingPlanInfo {
  key: 'starter' | 'solo' | 'agency' | 'team';
  label: string;
  maxPages: number;
  monthlyAiLimit: number;
  priceInrPaise: number;
  priceInrDisplay: string;
  priceUsdDisplay: string;
}

export interface BillingSummary {
  plan: 'starter' | 'solo' | 'agency' | 'team';
  planLabel: string;
  maxPages: number;
  pagesUsed: number;
  monthlyAiLimit: number;
  gstin?: string | null;
  billingState?: string | null;
  razorpayConfigured: boolean;
  razorpayKeyId: string | null;
  dodoConfigured?: boolean;
  hasDodoCustomer?: boolean;
  plans: BillingPlanInfo[];
  orders: Array<{
    id: string;
    plan: string;
    razorpay_order_id: string;
    amount_paise: number;
    currency: string;
    status: string;
    created_at: string;
    paid_at: string | null;
  }>;
}

export interface ApiErrorShape {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  plan: string;
  timezone: string;
  role: 'owner' | 'admin' | 'member';
}

export interface ProjectItem {
  id: string;
  name: string;
  site_origin: string;
  ignore_hosts?: string[];
  created_at: string;
}

export interface PageItem {
  id: string;
  project_id: string;
  url: string;
  label: string | null;
  enabled: boolean;
  schedule_cron?: string | null;
  wait_for_selector?: string | null;
  wait_ms?: number | null;
  threshold_pct: string;
  mask_selectors?: string[];
}

export interface CheckRunItem {
  id: string;
  page_id: string;
  status: string;
  failure_code?: string | null | undefined;
  trigger_source: string;
  pixel_diff_pct: string | null;
  dom_changed: boolean;
  new_console_errors: number;
  critical_network_failures: number;
  ai_called: boolean;
  ai_model: string | null;
  diagnostics?: {
    loadTimeMs?: number;
    consoleErrors?: string[];
    networkFailures?: string[];
    missingSelectors?: string[];
  };
  created_at: string;
}

export interface WebhookItem {
  id: string;
  project_id: string;
  name: string;
  enabled: boolean;
  created_at: string;
}

export interface VisualDiffItem {
  id: string;
  run_id: string;
  viewport: 'desktop' | 'mobile';
  pixel_diff_pct: string;
  findings: Array<{
    severity: string;
    category: string;
    isDynamicNoise: boolean;
    humanSummary: string;
    suggestedFix: string | null;
    confidence: number;
  }>;
}

export interface IncidentItem {
  id: string;
  page_id: string;
  first_run_id: string;
  latest_run_id: string;
  status: string;
  severity: string;
  title: string;
  summary: string;
  opened_at: string;
}

export interface ChannelItem {
  id: string;
  kind: 'email' | 'slack_webhook';
  name: string;
  enabled: boolean;
  created_at: string;
}

const ERROR_CODE_MAP: Record<string, string> = {
  unauthorized: 'Your session has expired. Please sign in again.',
  invalid_credentials: 'Email or password is incorrect, or your email is not verified yet.',
  origin_mismatch: 'Security verification check failed. Refresh the page and try again.',
  csrf_invalid: 'Your security token expired. Please refresh the page and try again.',
  invalid_token: 'This verification or reset link is invalid or has expired. Request a new link.',
  rate_limited: 'Too many requests in a short time. Please wait a moment and try again.',
  invalid_target_url:
    'Please enter a valid public website URL starting with https:// (private or local network addresses are blocked).',
  invalid_slack_host: 'Slack webhooks must use an official https://hooks.slack.com URL.',
  plan_limit_reached: 'You have reached the page limit on your current plan.',
  plan_quota_exceeded: 'Daily or monthly scan quota reached for your current plan.',
  dodo_not_configured: 'USD checkout is not enabled in this demo workspace yet.',
  razorpay_not_configured: 'INR checkout is not enabled in this demo workspace yet.',
  billing_unconfigured: 'Billing is not enabled in this demo workspace yet.',
  slug_taken: 'That workspace URL slug is already in use. Please choose another one.',
  conflict: 'A matching record already exists.',
  not_found: 'The requested item could not be found or was already removed.',
  sitemap_fetch_failed: 'Could not download the sitemap XML from that URL.',
  internal_error: 'Something went wrong on the server. Please try again in a few seconds.',
};

export function humanizeRunFailureCode(code: string | null | undefined): string {
  switch (code) {
    case 'target_blocked':
      return 'Blocked by SSRF security policy (private IP or restricted host).';
    case 'invalid_url':
      return 'Target URL format is invalid.';
    case 'browser_timeout':
      return 'Target page took too long to load (exceeded 30s timeout).';
    case 'browser_crashed':
      return 'Headless Chromium crashed while rendering this page. Retry the check.';
    case 'network_timeout':
      return 'Network request to target website timed out.';
    case 'network_unreachable':
      return 'Could not connect to the target domain (DNS or connection refused).';
    case 'missing_baseline_approver':
      return 'Workspace owner is required to approve the first baseline.';
    case 'page_not_found':
      return 'Monitored page was deleted before the worker ran.';
    case 'r2_put_failed':
    case 'r2_get_failed':
      return 'Screenshot storage could not be accessed. Please retry.';
    case 'artifact_missing':
      return 'Baseline screenshot was missing on ephemeral storage. Run Check again to capture a fresh baseline.';
    default:
      return code ? `Scan interrupted (${code.replaceAll('_', ' ')}). Try running the check again.` : 'Scan could not complete. Try running the check again.';
  }
}

export function humanizeApiError(status: number, code?: string, serverMessage?: string): string {
  if (code && ERROR_CODE_MAP[code]) {
    if (code === 'plan_limit_reached' || code === 'plan_quota_exceeded') {
      return serverMessage ?? ERROR_CODE_MAP[code]!;
    }
    return ERROR_CODE_MAP[code]!;
  }
  if (code === 'validation_error' && serverMessage) {
    return serverMessage
      .replace(/^email:\s*/i, 'Email: ')
      .replace(/^password:\s*/i, 'Password: ')
      .replace(/^newPassword:\s*/i, 'New password: ')
      .replace(/^url:\s*/i, 'Website URL: ')
      .replace(/^siteOrigin:\s*/i, 'Site URL: ')
      .replace(/String must contain at least (\d+) character\(s\)/gi, 'must be at least $1 characters long')
      .replace(/Invalid url/gi, 'must be a valid URL starting with https://')
      .replace(/Invalid email/gi, 'must be a valid email address');
  }
  if (status === 502 || status === 503 || status === 504) {
    return 'The backend server is waking up or temporarily busy (~15s on free tier). Please retry in a moment.';
  }
  if (status === 429) {
    return serverMessage || 'Too many attempts. Please wait a minute and try again.';
  }
  if (status >= 500) {
    return 'Server error occurred while processing your request. Please retry shortly.';
  }
  return serverMessage || `Unexpected request error (HTTP ${status}).`;
}

export class ApiClient {
  private csrfToken: string | null = null;

  constructor(private readonly baseUrl: string) {}

  setCsrfToken(token: string | null): void {
    this.csrfToken = token;
  }

  getCsrfToken(): string | null {
    return this.csrfToken;
  }

  artifactUrl(workspaceId: string, runId: string, viewport: 'desktop' | 'mobile', kind: 'baseline' | 'current' | 'diff'): string {
    return `${this.baseUrl}/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(runId)}/${viewport}/${kind}`;
  }

  publicAuditPreviewUrl(token: string, viewport: 'desktop' | 'mobile'): string {
    return `${this.baseUrl}/v1/public-audits/${encodeURIComponent(token)}/preview/${viewport}`;
  }

  billingInvoicePdfUrl(workspaceId: string, invoiceId: string): string {
    return `${this.baseUrl}/v1/workspaces/${encodeURIComponent(workspaceId)}/billing/invoices/${encodeURIComponent(invoiceId)}/pdf`;
  }

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && this.csrfToken) {
      headers.set('X-CSRF-Token', this.csrfToken);
    }

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        credentials: 'include',
      });
    } catch {
      throw new Error(
        'Cannot reach the LayoutGuard server right now. Check your connection or wait ~15s if the backend is waking up.',
      );
    }

    const contentType = res.headers.get('content-type') ?? '';
    let json: ({ data?: T } & Partial<ApiErrorShape>) | null = null;
    if (contentType.includes('application/json')) {
      json = (await res.json().catch(() => null)) as ({ data?: T } & Partial<ApiErrorShape>) | null;
    }

    if (!res.ok) {
      throw new Error(humanizeApiError(res.status, json?.error?.code, json?.error?.message));
    }
    if (!json || !('data' in json)) {
      throw new Error('Received an unexpected empty response from the server.');
    }
    return json.data as T;
  }
}
