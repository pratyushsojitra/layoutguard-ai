import http from 'node:http';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { isNonPublicIp, type DnsResolver } from '@layoutguard/security';

const defaultResolver: DnsResolver = async (hostname: string) => {
  const recs = await lookup(hostname, { all: true, verbatim: true });
  return recs.map((r) => r.address);
};

export interface SsrfProxyOptions {
  dnsResolver?: DnsResolver;
  allowPrivateForTests?: boolean;
}

/**
 * Local HTTP CONNECT forwarding proxy for Chromium.
 * Resolves DNS itself, validates every resolved IP with isNonPublicIp,
 * and connects directly to the pinned IP to prevent DNS rebinding.
 */
export class SsrfForwardingProxy {
  private server: http.Server | null = null;
  private port = 0;
  private readonly dnsResolver: DnsResolver;
  private readonly allowPrivateForTests: boolean;

  constructor(opts: SsrfProxyOptions = {}) {
    this.dnsResolver = opts.dnsResolver ?? defaultResolver;
    this.allowPrivateForTests = opts.allowPrivateForTests ?? false;
  }

  get proxyUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async resolveAndPin(hostname: string): Promise<string> {
    if (net.isIP(hostname) !== 0) {
      if (!this.allowPrivateForTests && isNonPublicIp(hostname)) {
        throw new Error('ssrf_proxy_blocked_ip');
      }
      return hostname;
    }

    const ips = await this.dnsResolver(hostname);
    if (ips.length === 0) {
      throw new Error('ssrf_proxy_dns_empty');
    }

    for (const ip of ips) {
      if (!this.allowPrivateForTests && isNonPublicIp(ip)) {
        throw new Error('ssrf_proxy_blocked_ip');
      }
    }

    return ips[0]!;
  }

  async start(): Promise<number> {
    if (this.server) return this.port;

    this.server = http.createServer((_req, res) => {
      res.writeHead(405);
      res.end('CONNECT only');
    });

    this.server.on('connect', (req, clientSocket, head) => {
      void (async () => {
        try {
          const rawTarget = req.url ?? '';
          const lastColon = rawTarget.lastIndexOf(':');
          const host = lastColon > 0 ? rawTarget.slice(0, lastColon).replace(/^\[|\]$/g, '') : rawTarget;
          const port = lastColon > 0 ? Number(rawTarget.slice(lastColon + 1)) : 443;

          if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) {
            clientSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
            clientSocket.destroy();
            return;
          }

          const pinnedIp = await this.resolveAndPin(host);
          const upstream = net.connect({ host: pinnedIp, port }, () => {
            clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length > 0) upstream.write(head);
            upstream.pipe(clientSocket);
            clientSocket.pipe(upstream);
          });

          upstream.on('error', () => {
            clientSocket.destroy();
          });
          clientSocket.on('error', () => {
            upstream.destroy();
          });
        } catch {
          clientSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          clientSocket.destroy();
        }
      })();
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        this.port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    return this.port;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
    this.port = 0;
  }
}
