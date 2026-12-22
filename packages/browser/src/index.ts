import { chromium, type Browser } from 'playwright';
import { computeDomHash, type DomSignatureInput } from '@layoutguard/diff';
import { validateTargetUrl } from '@layoutguard/security';
import { SsrfForwardingProxy } from './ssrfProxy.js';

export interface LayoutIssue {
  code: 'horizontal_overflow' | 'broken_images' | 'clipped_cta' | 'small_tap_target';
  severity: 'critical' | 'high' | 'medium';
  message: string;
}

export type ViewportName = 'desktop' | 'mobile' | 'tablet';

export interface ViewportCapture {
  viewport: ViewportName;
  width: number;
  height: number;
  loadTimeMs: number;
  pngBuffer: Buffer;
  previewJpegBase64?: string;
  domHash: string;
  newConsoleErrors: string[];
  criticalNetworkFailures: string[];
  lowSeveritySignals: string[];
  missingCriticalSelectors: string[];
  layoutIssues: LayoutIssue[];
}

export interface CaptureOptions {
  targetUrl: string;
  maskSelectors: string[];
  criticalSelectors: string[];
  viewports?: ViewportName[];
  waitForSelector?: string | null;
  waitMs?: number | null;
  navigationTimeoutMs?: number;
  capturePreview?: boolean;
  allowHttpForTests?: boolean;
  allowIpLiteralsForTests?: boolean;
  ignoreHosts?: string[];
  authHeaders?: Record<string, string>;
  authCookies?: Array<{ name: string; value: string; path?: string }>;
  maxFullPageHeightPx?: number;
}

const VIEWPORT_DIMS: Record<ViewportName, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
};

const DEFAULT_NOISY_CONSOLE_PATTERNS = [
  'ResizeObserver loop',
  'favicon.ico',
  'Download the React DevTools',
];

function isHostIgnored(urlStr: string, ignoreHosts: string[]): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return ignoreHosts.some((h) => {
      const clean = h.toLowerCase().trim();
      return clean.length > 0 && (host === clean || host.endsWith(`.${clean}`));
    });
  } catch {
    return false;
  }
}

export class IsolatedBrowserRunner {
  private browser: Browser | null = null;
  private proxy: SsrfForwardingProxy | null = null;
  private runsSinceRestart = 0;
  private activeCaptures = 0;
  private restartRequested = false;

  constructor(private readonly maxRunsBeforeRestart = 30) {}

  requestRestart(): void {
    this.restartRequested = true;
    if (this.activeCaptures === 0) {
      void this.close();
    }
  }

  private async acquireBrowser(allowPrivateForTests = false): Promise<Browser> {
    if (
      this.browser &&
      this.activeCaptures === 0 &&
      (!this.browser.isConnected() || this.restartRequested || this.runsSinceRestart >= this.maxRunsBeforeRestart)
    ) {
      await this.close();
    }
    if (!this.browser) {
      if (!this.proxy) {
        this.proxy = new SsrfForwardingProxy({ allowPrivateForTests });
        await this.proxy.start();
      }
      const args = [
        '--disable-dev-shm-usage',
        `--proxy-server=${this.proxy.proxyUrl}`,
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      ];
      if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
        args.push('--no-sandbox');
      }
      const browser = await chromium.launch({
        headless: true,
        args,
      });
      browser.on('disconnected', () => {
        if (this.browser === browser) {
          this.browser = null;
          this.runsSinceRestart = 0;
          this.restartRequested = false;
        }
      });
      this.browser = browser;
      this.runsSinceRestart = 0;
      this.restartRequested = false;
    }
    this.activeCaptures += 1;
    this.runsSinceRestart += 1;
    return this.browser;
  }

  private async releaseBrowser(): Promise<void> {
    this.activeCaptures = Math.max(0, this.activeCaptures - 1);
    if (
      this.activeCaptures === 0 &&
      (this.restartRequested || this.runsSinceRestart >= this.maxRunsBeforeRestart)
    ) {
      await this.close();
    }
  }

  async close(): Promise<void> {
    if (this.activeCaptures > 0) {
      this.restartRequested = true;
      return;
    }
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
      this.runsSinceRestart = 0;
      this.restartRequested = false;
    }
    if (this.proxy) {
      await this.proxy.stop().catch(() => {});
      this.proxy = null;
    }
  }

  async capturePage(opts: CaptureOptions): Promise<ViewportCapture[]> {
    await validateTargetUrl(opts.targetUrl, {
      allowHttp: opts.allowHttpForTests ?? false,
      allowIpLiterals: opts.allowIpLiteralsForTests ?? false,
      allowPrivateForTests: opts.allowIpLiteralsForTests ?? false,
    });

    const browser = await this.acquireBrowser(opts.allowIpLiteralsForTests ?? false);

    try {
      const vpNames: ViewportName[] = opts.viewports && opts.viewports.length > 0 ? opts.viewports : ['desktop', 'mobile'];
      const results: ViewportCapture[] = [];

      const targetUrlObj = new URL(opts.targetUrl);
      const targetOrigin = targetUrlObj.origin;
      const targetDomain = targetUrlObj.hostname;
      const ignoreHosts = opts.ignoreHosts ?? [];

      for (const vpName of vpNames) {
        const vp = VIEWPORT_DIMS[vpName];
        const context = await browser.newContext({
          viewport: { width: vp.width, height: vp.height },
          reducedMotion: 'reduce',
          locale: 'en-US',
          timezoneId: 'UTC',
          colorScheme: 'light',
          serviceWorkers: 'block',
          acceptDownloads: false,
        });

        if (opts.authCookies && opts.authCookies.length > 0) {
          await context.addCookies(
            opts.authCookies.map((c) => ({
              name: c.name,
              value: c.value,
              domain: targetDomain,
              path: c.path ?? '/',
            })),
          );
        }

        const captureTimeoutMs = (opts as { captureTimeoutMs?: number }).captureTimeoutMs ?? 60_000;
        let timeoutHandle: NodeJS.Timeout | undefined;
        const runViewport = async (): Promise<void> => {
          const page = await context.newPage();
          page.on('dialog', (d) => {
            void d.dismiss().catch(() => {});
          });
          page.on('download', (d) => {
            void d.cancel().catch(() => {});
          });

          const consoleErrors: string[] = [];
          const criticalFailures: string[] = [];
          const lowSeveritySignals: string[] = [];
          const MAX_RESPONSE_BYTES = 15 * 1024 * 1024;
          const MAX_REDIRECTS = 10;

          const cdp = await context.newCDPSession(page).catch(() => null);
          if (cdp) {
            await cdp.send('Network.enable').catch(() => {});
            cdp.on('Network.loadingFinished', (ev: { encodedDataLength?: number; requestId: string }) => {
              if ((ev.encodedDataLength ?? 0) > MAX_RESPONSE_BYTES) {
                lowSeveritySignals.push(`response_too_large:${ev.requestId}`);
              }
            });
          }

          await page.route('**/*', async (route) => {
            const req = route.request();
            const reqUrl = req.url();
            if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
              await route.continue();
              return;
            }
            if (['media', 'websocket'].includes(req.resourceType())) {
              await route.abort();
              return;
            }
            let redirects = 0;
            let prev = req.redirectedFrom();
            while (prev) {
              redirects += 1;
              if (redirects > MAX_REDIRECTS) {
                await route.abort();
                return;
              }
              prev = prev.redirectedFrom();
            }
            try {
              await validateTargetUrl(reqUrl, {
                allowHttp: opts.allowHttpForTests ?? false,
                allowIpLiterals: opts.allowIpLiteralsForTests ?? false,
                allowPrivateForTests: opts.allowIpLiteralsForTests ?? false,
              });
              const reqOrigin = new URL(reqUrl).origin;
              if (reqOrigin === targetOrigin) {
                if (opts.authHeaders) {
                  await route.continue({
                    headers: {
                      ...req.headers(),
                      ...opts.authHeaders,
                    },
                  });
                } else {
                  await route.continue();
                }
              } else {
                const { cookie: _c, ...restHeaders } = req.headers();
                await route.continue({ headers: restHeaders });
              }
            } catch {
              await route.abort();
            }
          });

          page.on('console', (msg) => {
            if (msg.type() === 'error') {
              const text = msg.text().slice(0, 300);
              const locUrl = msg.location()?.url ?? '';
              const isNoisy = DEFAULT_NOISY_CONSOLE_PATTERNS.some((p) => text.includes(p));
              if (!isNoisy && (!locUrl || !isHostIgnored(locUrl, ignoreHosts))) {
                consoleErrors.push(text);
              }
            }
          });

          page.on('response', (res) => {
            const lenHeader = res.headers()['content-length'];
            if (lenHeader && Number(lenHeader) > MAX_RESPONSE_BYTES) {
              lowSeveritySignals.push(`response_too_large:${res.url().slice(0, 120)}`);
            }
            const type = res.request().resourceType();
            if (
              res.status() >= 500 &&
              ['document', 'stylesheet', 'script'].includes(type) &&
              !isHostIgnored(res.url(), ignoreHosts)
            ) {
              criticalFailures.push(`${res.status()} ${type}`);
            }
          });

          const navStart = Date.now();
          await page.goto(opts.targetUrl, {
            waitUntil: 'domcontentloaded',
            timeout: opts.navigationTimeoutMs ?? 15_000,
          });
          const loadTimeMs = Date.now() - navStart;

          if (opts.waitForSelector) {
            await page.waitForSelector(opts.waitForSelector, { timeout: 10_000 }).catch(() => {});
          }
          await page.waitForTimeout(opts.waitMs ?? 500);

          // Stabilize page: scroll for lazy loading, wait for fonts + capped networkidle, freeze animations/carets.
          await page.evaluate(async () => {
            const step = Math.max(window.innerHeight, 400);
            for (let y = 0; y < Math.min(document.body.scrollHeight, 12000); y += step) {
              window.scrollTo(0, y);
              await new Promise((r) => setTimeout(r, 80));
            }
            window.scrollTo(0, 0);
            if (document.fonts && document.fonts.ready) {
              await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 3000))]);
            }
          }).catch(() => {});

          await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
          await page.addStyleTag({
            content: '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }',
          }).catch(() => {});

          if (opts.maskSelectors.length > 0) {
            await page.addStyleTag({
              content: `${opts.maskSelectors.join(', ')} { visibility: hidden !important; }`,
            });
          }

          const missingCriticalSelectors: string[] = [];
          for (const selector of opts.criticalSelectors) {
            const count = await page.locator(selector).count();
            if (count === 0) {
              missingCriticalSelectors.push(selector);
            }
          }

          // Compute DOM signature and layoutIssues AFTER stabilization so they match the screenshot state
          const domSig: DomSignatureInput = await page.evaluate((criticalSels: string[]) => {
            const tagCounts: Record<string, number> = {};
            for (const el of document.querySelectorAll('*')) {
              const tag = el.tagName.toLowerCase();
              tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
            }
            const landmarks = ['header', 'nav', 'main', 'footer'].filter(
              (s) => document.querySelector(s) !== null,
            );
            const criticalBounds: Array<{
              selector: string;
              x: number;
              y: number;
              width: number;
              height: number;
            }> = [];
            for (const sel of criticalSels) {
              const el = document.querySelector(sel);
              if (el) {
                const r = el.getBoundingClientRect();
                criticalBounds.push({
                  selector: sel,
                  x: r.x,
                  y: r.y,
                  width: r.width,
                  height: r.height,
                });
              }
            }
            const headingOutline = Array.from(document.querySelectorAll('h1, h2, h3'))
              .slice(0, 20)
              .map((h) => h.tagName.toLowerCase());
            const imageCount = document.querySelectorAll('img').length;
            const ctaCount = document.querySelectorAll('button, a[role="button"], input[type="submit"]').length;
            return {
              tagCounts,
              landmarkSelectorsPresent: landmarks,
              criticalBounds,
              headingOutline,
              imageCount,
              ctaCount,
            };
          }, opts.criticalSelectors);

          const layoutIssues = await page.evaluate((vpWidth: number): LayoutIssue[] => {
            const issues: LayoutIssue[] = [];
            const overflowPx = Math.round(document.documentElement.scrollWidth - window.innerWidth);
            if (overflowPx > 2) {
              issues.push({
                code: 'horizontal_overflow',
                severity: 'high',
                message: `Horizontal overflow of +${overflowPx}px detected (breaks mobile/responsive layout).`,
              });
            }

            let brokenImgs = 0;
            for (const img of document.querySelectorAll('img')) {
              if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
                brokenImgs += 1;
              }
            }
            if (brokenImgs > 0) {
              issues.push({
                code: 'broken_images',
                severity: 'critical',
                message: `${brokenImgs} broken image(s) failed to load (naturalWidth = 0).`,
              });
            }

            let clippedCtas = 0;
            for (const el of document.querySelectorAll('button, a[role="button"], input[type="submit"]')) {
              const rect = el.getBoundingClientRect();
              const style = window.getComputedStyle(el);
              if (style.display === 'none' || style.visibility === 'hidden') continue;
              if (rect.width > 0 && rect.height > 0 && (rect.right > window.innerWidth + 2 || rect.left < -2)) {
                clippedCtas += 1;
              }
            }
            if (clippedCtas > 0) {
              issues.push({
                code: 'clipped_cta',
                severity: 'critical',
                message: `${clippedCtas} CTA button(s) extend outside the viewport edge.`,
              });
            }

            if (vpWidth <= 480) {
              let tinyTargets = 0;
              for (const el of document.querySelectorAll('a, button')) {
                const rect = el.getBoundingClientRect();
                const style = window.getComputedStyle(el);
                if (style.display === 'none' || style.visibility === 'hidden') continue;
                if (rect.width > 0 && rect.height > 0 && (rect.width < 24 || rect.height < 24)) {
                  tinyTargets += 1;
                }
              }
              if (tinyTargets >= 3) {
                issues.push({
                  code: 'small_tap_target',
                  severity: 'medium',
                  message: `${tinyTargets} mobile tap targets are smaller than 24×24px.`,
                });
              }
            }

            return issues;
          }, vp.width);

          const maxCapHeight = opts.maxFullPageHeightPx ?? 12000;
          const docHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, window.innerHeight)).catch(() => vp.height);
          const clipHeight = Math.min(Math.max(docHeight, vp.height), maxCapHeight);

          let pngBuffer: Buffer;
          try {
            pngBuffer = await page.screenshot({
              type: 'png',
              fullPage: true,
              clip: { x: 0, y: 0, width: vp.width, height: clipHeight },
            });
          } catch {
            pngBuffer = await page.screenshot({ type: 'png', fullPage: false });
          }

          const previewJpegBase64 = opts.capturePreview
            ? (await page.screenshot({ type: 'jpeg', quality: 50, fullPage: false })).toString('base64')
            : undefined;

          results.push({
            viewport: vpName,
            width: vp.width,
            height: vp.height,
            loadTimeMs,
            pngBuffer,
            ...(previewJpegBase64 ? { previewJpegBase64 } : {}),
            domHash: computeDomHash(domSig),
            newConsoleErrors: [...new Set(consoleErrors)],
            criticalNetworkFailures: [...new Set(criticalFailures)],
            lowSeveritySignals: [...new Set(lowSeveritySignals)],
            missingCriticalSelectors,
            layoutIssues,
          });
        };

        try {
          await Promise.race([
            runViewport(),
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(() => {
                reject(new Error('browser_timeout'));
              }, captureTimeoutMs);
            }),
          ]);
        } finally {
          if (timeoutHandle) clearTimeout(timeoutHandle);
          await context.close().catch(() => {});
        }
      }

      return results;
    } finally {
      await this.releaseBrowser();
    }
  }
}

export * from './storage.js';
export * from './ssrfProxy.js';
