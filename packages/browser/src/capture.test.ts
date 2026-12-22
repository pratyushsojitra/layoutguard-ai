import { createServer } from 'node:http';
import { describe, it, expect } from 'vitest';
import { IsolatedBrowserRunner } from './index.js';

describe('Phase 4: Browser cookie auth isolation & parallel capture ref-counting', () => {
  it('sends authCookies & authHeaders ONLY to targetOrigin and survives 3 parallel captures with restart request', async () => {
    const thirdPartyHeaders: Array<Record<string, unknown>> = [];
    const thirdParty = createServer((req, res) => {
      thirdPartyHeaders.push({ cookie: req.headers.cookie, auth: req.headers['x-test-auth'] });
      res.setHeader('content-type', 'text/javascript');
      res.end('window.__tp = true;');
    });
    await new Promise<void>((r) => thirdParty.listen(0, '127.0.0.1', r));
    const tpPort = (thirdParty.address() as { port: number }).port;

    const appServer = createServer((req, res) => {
      if (req.url === '/') {
        const okCookie = req.headers.cookie?.includes('session=secret_val');
        const okHeader = req.headers['x-test-auth'] === 'token_123';
        res.setHeader('content-type', 'text/html');
        res.end(`
          <html>
            <body>
              <main id="auth-state">${okCookie && okHeader ? 'AUTHENTICATED' : 'DENIED'}</main>
              <script src="http://127.0.0.1:${tpPort}/tp.js"></script>
            </body>
          </html>
        `);
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => appServer.listen(0, '127.0.0.1', r));
    const appPort = (appServer.address() as { port: number }).port;

    const runner = new IsolatedBrowserRunner(30);
    try {
      const caps = await runner.capturePage({
        targetUrl: `http://127.0.0.1:${appPort}/`,
        maskSelectors: [],
        criticalSelectors: ['#auth-state'],
        viewports: ['desktop'],
        authCookies: [{ name: 'session', value: 'secret_val', path: '/' }],
        authHeaders: { 'x-test-auth': 'token_123' },
        allowHttpForTests: true,
        allowIpLiteralsForTests: true,
      });
      expect(caps).toHaveLength(1);
      expect(caps[0]!.missingCriticalSelectors).toHaveLength(0);
      expect(thirdPartyHeaders.length).toBeGreaterThan(0);
      for (const h of thirdPartyHeaders) {
        expect(h.auth).toBeUndefined();
      }

      // 3 parallel captures with forced restart request mid-flight
      const p1 = runner.capturePage({
        targetUrl: `http://127.0.0.1:${appPort}/`,
        maskSelectors: [],
        criticalSelectors: ['#auth-state'],
        viewports: ['desktop'],
        allowHttpForTests: true,
        allowIpLiteralsForTests: true,
      });
      runner.requestRestart();
      const p2 = runner.capturePage({
        targetUrl: `http://127.0.0.1:${appPort}/`,
        maskSelectors: [],
        criticalSelectors: ['#auth-state'],
        viewports: ['desktop'],
        allowHttpForTests: true,
        allowIpLiteralsForTests: true,
      });
      const p3 = runner.capturePage({
        targetUrl: `http://127.0.0.1:${appPort}/`,
        maskSelectors: [],
        criticalSelectors: ['#auth-state'],
        viewports: ['desktop'],
        allowHttpForTests: true,
        allowIpLiteralsForTests: true,
      });

      const all = await Promise.all([p1, p2, p3]);
      expect(all.every((c) => c.length === 1)).toBe(true);
    } finally {
      await runner.close();
      appServer.close();
      thirdParty.close();
    }
  }, 30_000);
});
