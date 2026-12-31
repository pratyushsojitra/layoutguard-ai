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

    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      credentials: 'include',
    });

    const json = (await res.json()) as { data?: T } & Partial<ApiErrorShape>;
    if (!res.ok) {
      throw new Error(json.error?.message ?? `Request failed (${res.status})`);
    }
    return json.data as T;
  }
}
