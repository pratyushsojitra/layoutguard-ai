import { describe, it, expect } from 'vitest';
import net from 'node:net';
import { SsrfForwardingProxy } from './ssrfProxy.js';

describe('Phase 6: SSRF forwarding proxy with pinned IP & DNS rebinding defense', () => {
  it('blocks DNS rebinding when resolver flips to private IP', async () => {
    let call = 0;
    const flippingResolver = async () => {
      call += 1;
      if (call === 1) return ['93.184.216.34'];
      return ['127.0.0.1'];
    };

    const proxy = new SsrfForwardingProxy({ dnsResolver: flippingResolver });
    await proxy.start();

    try {
      const firstIp = await proxy.resolveAndPin('rebind.example.com');
      expect(firstIp).toBe('93.184.216.34');

      // Second lookup flips to 127.0.0.1 -> proxy CONNECT must return 403 Forbidden
      const statusLine = await new Promise<string>((resolve, reject) => {
        const port = Number(new URL(proxy.proxyUrl).port);
        const sock = net.connect({ host: '127.0.0.1', port }, () => {
          sock.write('CONNECT rebind.example.com:443 HTTP/1.1\r\nHost: rebind.example.com:443\r\n\r\n');
        });
        sock.once('data', (chunk) => {
          resolve(chunk.toString('utf8').split('\r\n')[0] ?? '');
          sock.destroy();
        });
        sock.on('error', reject);
      });

      expect(statusLine).toBe('HTTP/1.1 403 Forbidden');
    } finally {
      await proxy.stop();
    }
  });
});
