import { chromium, type Browser } from 'playwright';
import { computeDomHash, type DomSignatureInput } from '@layoutguard/diff';
import { validateTargetUrl } from '@layoutguard/security';

export interface LayoutIssue {
  code: 'horizontal_overflow' | 'broken_images' | 'clipped_cta' | 'small_tap_target';
  severity: 'critical' | 'high' | 'medium';
  message: string;
}

export interface ViewportCapture {
  viewport: 'desktop' | 'mobile';
  width: number;
  height: number;
  loadTimeMs: number;
  pngBuffer: Buffer;
  previewJpegBase64?: string;
  domHash: string;
  newConsoleErrors: string[];
  criticalNetworkFailures: string[];
  missingCriticalSelectors: string[];
  layoutIssues: LayoutIssue[];
}

export interface CaptureOptions {
  targetUrl: string;
  maskSelectors: string[];
  criticalSelectors: string[];
  navigationTimeoutMs?: number;
  capturePreview?: boolean;
  allowHttpForTests?: boolean;
  allowIpLiteralsForTests?: boolean;
}

export class IsolatedBrowserRunner {
  private browser: Browser | null = null;
  private runsSinceRestart = 0;

  constructor(private readonly maxRunsBeforeRestart = 30) {}

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser && this.runsSinceRestart >= this.maxRunsBeforeRestart) {
      await this.close();
    }
    if (!this.browser) {
      this.browser = await chromium.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
      this.runsSinceRestart = 0;
    }
    return this.browser;
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
      this.runsSinceRestart = 0;
    }
  }

  async capturePage(opts: CaptureOptions): Promise<ViewportCapture[]> {
    await validateTargetUrl(opts.targetUrl, {
      allowHttp: opts.allowHttpForTests ?? false,
      allowIpLiterals: opts.allowIpLiteralsForTests ?? false,
    });

    const browser = await this.ensureBrowser();
    this.runsSinceRestart += 1;

    const viewports: Array<{ name: 'desktop' | 'mobile'; width: number; height: number }> = [
      { name: 'desktop', width: 1440, height: 900 },
      { name: 'mobile', width: 390, height: 844 },
    ];

    const results: ViewportCapture[] = [];

    for (const vp of viewports) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        reducedMotion: 'reduce',
        locale: 'en-US',
        timezoneId: 'UTC',
        colorScheme: 'light',
        serviceWorkers: 'block',
      });

      try {
        const page = await context.newPage();
        const consoleErrors: string[] = [];
        const criticalFailures: string[] = [];

        // Defense-in-depth SSRF check on every browser request and subresource.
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
          try {
            await validateTargetUrl(reqUrl, {
              allowHttp: opts.allowHttpForTests ?? false,
              allowIpLiterals: opts.allowIpLiteralsForTests ?? false,
            });
            await route.continue();
          } catch {
            await route.abort();
          }
        });

        page.on('console', (msg) => {
          if (msg.type() === 'error') {
            consoleErrors.push(msg.text().slice(0, 300));
          }
        });

        page.on('response', (res) => {
          const type = res.request().resourceType();
          if (res.status() >= 500 && ['document', 'stylesheet', 'script'].includes(type)) {
            criticalFailures.push(`${res.status()} ${type}`);
          }
        });

        const navStart = Date.now();
        await page.goto(opts.targetUrl, {
          waitUntil: 'domcontentloaded',
          timeout: opts.navigationTimeoutMs ?? 15_000,
        });
        const loadTimeMs = Date.now() - navStart;
        await page.waitForTimeout(500);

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
          return { tagCounts, landmarkSelectorsPresent: landmarks, criticalBounds };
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

        const pngBuffer = await page.screenshot({ type: 'png', fullPage: false });
        const previewJpegBase64 = opts.capturePreview
          ? (await page.screenshot({ type: 'jpeg', quality: 50, fullPage: false })).toString('base64')
          : undefined;

        results.push({
          viewport: vp.name,
          width: vp.width,
          height: vp.height,
          loadTimeMs,
          pngBuffer,
          ...(previewJpegBase64 ? { previewJpegBase64 } : {}),
          domHash: computeDomHash(domSig),
          newConsoleErrors: [...new Set(consoleErrors)],
          criticalNetworkFailures: [...new Set(criticalFailures)],
          missingCriticalSelectors,
          layoutIssues,
        });
      } finally {
        await context.close();
      }
    }

    return results;
  }
}

export * from './storage.js';
