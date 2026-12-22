import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export interface ValidatedTarget {
  url: URL;
  resolvedIps: string[];
}

export type DnsResolver = (hostname: string) => Promise<string[]>;

const defaultDnsResolver: DnsResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
};

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    result = (result * 256) + num;
  }
  return result >>> 0;
}

function isNonPublicIpv4(ip: string): boolean {
  const n = parseIpv4ToUint32(ip);
  if (n === null) return true;

  const first = (n >>> 24) & 0xff;
  const second = (n >>> 16) & 0xff;

  // 0.0.0.0/8 (unspecified / "this network")
  if (first === 0) return true;
  // 10.0.0.0/8 (RFC1918 private)
  if (first === 10) return true;
  // 100.64.0.0/10 (CGNAT)
  if (first === 100 && second >= 64 && second <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (first === 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata)
  if (first === 169 && second === 254) return true;
  // 172.16.0.0/12 (RFC1918 private)
  if (first === 172 && second >= 16 && second <= 31) return true;
  // 192.0.0.0/24, 192.0.2.0/24 (IETF protocol / TEST-NET-1)
  if (first === 192 && second === 0 && (((n >>> 8) & 0xff) === 0 || ((n >>> 8) & 0xff) === 2)) {
    return true;
  }
  // 192.168.0.0/16 (RFC1918 private)
  if (first === 192 && second === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (first === 198 && (second === 18 || second === 19)) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved/broadcast)
  if (first >= 224) return true;

  return false;
}

function expandIpv6(ip: string): number[] | null {
  // Strip zone index if present (e.g. fe80::1%eth0)
  const withoutZone = ip.split('%')[0] ?? ip;
  const parts = withoutZone.toLowerCase().split('::');
  if (parts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i] ?? '';
      if (token.includes('.') && i === tokens.length - 1) {
        const v4 = parseIpv4ToUint32(token);
        if (v4 === null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(parseInt(token, 16));
      }
    }
    return out;
  };

  if (parts.length === 1) {
    const groups = parseSide(parts[0] ?? '');
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(parts[0] ?? '');
  const right = parseSide(parts[1] ?? '');
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/**
 * Returns true if the given IPv4 or IPv6 address is loopback, private, link-local,
 * metadata, CGNAT, multicast, unspecified, or IPv4-mapped non-public.
 */
export function isNonPublicIp(rawIp: string): boolean {
  const cleaned = rawIp.replace(/^\[|\]$/g, '');
  const version = isIP(cleaned);
  if (version === 4) {
    return isNonPublicIpv4(cleaned);
  }
  if (version === 6) {
    const groups = expandIpv6(cleaned);
    if (!groups) return true;
    const g0 = groups[0] ?? 0;
    const g1 = groups[1] ?? 0;
    const g2 = groups[2] ?? 0;
    const g3 = groups[3] ?? 0;
    const g4 = groups[4] ?? 0;
    const g5 = groups[5] ?? 0;
    const g6 = groups[6] ?? 0;
    const g7 = groups[7] ?? 0;

    // :: (unspecified) and ::1 (loopback)
    const isAllZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
    if (isAllZeroPrefix && g6 === 0 && (g7 === 0 || g7 === 1)) return true;

    // IPv4-mapped IPv6 (::ffff:a.b.c.d)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      const v4 = `${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`;
      return isNonPublicIpv4(v4);
    }

    // 64:ff9b::/96 (NAT64) - extract embedded IPv4
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      const v4 = `${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`;
      return isNonPublicIpv4(v4);
    }

    // Unique local addresses fc00::/7
    if ((g0 & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10
    if ((g0 & 0xffc0) === 0xfe80) return true;
    // Multicast ff00::/8
    if ((g0 & 0xff00) === 0xff00) return true;

    return false;
  }
  return true;
}

export interface TargetValidationOptions {
  allowHttp?: boolean;
  allowIpLiterals?: boolean;
  allowPrivateForTests?: boolean;
  resolver?: DnsResolver;
}

/**
 * Validates a target URL and resolves DNS to reject all private/loopback/metadata destinations.
 * Note: This is app-layer defense-in-depth and must be paired with network egress firewalling.
 */
export async function validateTargetUrl(
  rawUrl: string,
  options: TargetValidationOptions = {},
): Promise<ValidatedTarget> {
  const { allowHttp = false, allowIpLiterals = false, allowPrivateForTests = false, resolver = defaultDnsResolver } = options;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('invalid_url');
  }

  const allowedSchemes = allowHttp ? ['https:', 'http:'] : ['https:'];
  if (!allowedSchemes.includes(url.protocol)) {
    throw new Error('scheme_blocked');
  }

  if (url.username || url.password) {
    throw new Error('credentials_in_url');
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('host_blocked');
  }

  const unbracketed = hostname.replace(/^\[|\]$/g, '');
  if (isIP(unbracketed) !== 0) {
    if (!allowIpLiterals || (!allowPrivateForTests && isNonPublicIp(unbracketed))) {
      throw new Error('ip_literal_blocked');
    }
    return { url, resolvedIps: [unbracketed] };
  }

  const resolvedIps = await resolver(hostname);
  if (resolvedIps.length === 0) {
    throw new Error('dns_empty');
  }
  if (resolvedIps.some((ip) => isNonPublicIp(ip))) {
    throw new Error('address_blocked');
  }

  return { url, resolvedIps };
}
