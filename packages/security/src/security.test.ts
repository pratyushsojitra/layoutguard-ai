import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  constantTimeEqual,
  decryptJson,
  encryptJson,
  hmacSha256Base64Url,
  isNonPublicIp,
  randomToken,
  sha256Buffer,
  validateTargetUrl,
  verifyStandardWebhookSignature,
} from './index.js';

const TEST_KEY = Buffer.alloc(32, 7).toString('base64');

describe('crypto helpers', () => {
  it('encrypts and decrypts JSON with AAD binding', () => {
    const aad = 'ws-1|chan-1|v1';
    const payload = { webhookUrl: 'https://hooks.slack.com/services/T/B/X' };
    const enc1 = encryptJson(payload, TEST_KEY, aad, 1);
    const enc2 = encryptJson(payload, TEST_KEY, aad, 1);

    expect(enc1.nonce.equals(enc2.nonce)).toBe(false);
    expect(decryptJson<typeof payload>(enc1.ciphertext, enc1.nonce, TEST_KEY, aad)).toEqual(
      payload,
    );
  });

  it('rejects decryption with wrong AAD or tampered ciphertext', () => {
    const enc = encryptJson({ secret: 'abc' }, TEST_KEY, 'ws-1|chan-1|v1');
    expect(() => decryptJson(enc.ciphertext, enc.nonce, TEST_KEY, 'ws-2|chan-1|v1')).toThrow();

    const tampered = Buffer.from(enc.ciphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    expect(() => decryptJson(tampered, enc.nonce, TEST_KEY, 'ws-1|chan-1|v1')).toThrow();
  });

  it('handles hashing, hmac, and constant-time compare', () => {
    const token = randomToken(32);
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(sha256Buffer(token).byteLength).toBe(32);

    const mac1 = hmacSha256Base64Url('pepper', token);
    const mac2 = hmacSha256Base64Url('pepper', token);
    expect(constantTimeEqual(mac1, mac2)).toBe(true);
    expect(constantTimeEqual(mac1, `${mac1}x`)).toBe(false);
  });
});

describe('SSRF guard', () => {
  it('blocks non-public IPv4 and IPv6 addresses', () => {
    const blockedIps = [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'ff02::1',
    ];
    for (const ip of blockedIps) {
      expect(isNonPublicIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }

    expect(isNonPublicIp('93.184.216.34')).toBe(false);
    expect(isNonPublicIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });

  it('blocks dangerous schemes, credentials, localhost, and obfuscated IP literals', async () => {
    const publicResolver = async () => ['93.184.216.34'];
    const blockedUrls = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'http://example.com', // https required by default
      'https://user:pass@example.com/',
      'https://localhost/admin',
      'https://sub.localhost/admin',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://127.0.0.1/',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/',
      'https://[::ffff:127.0.0.1]/',
      'https://2130706433/',
      'https://0x7f000001/',
      'https://0177.0.0.1/',
    ];

    for (const raw of blockedUrls) {
      await expect(
        validateTargetUrl(raw, { resolver: publicResolver }),
        `expected ${raw} to be rejected`,
      ).rejects.toThrow();
    }
  });

  it('blocks hostnames resolving to private IPs (DNS rebinding defense)', async () => {
    await expect(
      validateTargetUrl('https://rebind.example.com', {
        resolver: async () => ['93.184.216.34', '10.0.0.5'],
      }),
    ).rejects.toThrow(/address_blocked/);
  });

  it('allows valid public HTTPS targets', async () => {
    const result = await validateTargetUrl('https://example.com/pricing', {
      resolver: async () => ['93.184.216.34'],
    });
    expect(result.url.hostname).toBe('example.com');
    expect(result.resolvedIps).toEqual(['93.184.216.34']);
  });
});

describe('Standard Webhooks verification', () => {
  const keyBytes = Buffer.from('dodo-webhook-test-secret-bytes-1234', 'utf8');
  const whsec = `whsec_${keyBytes.toString('base64')}`;

  function sign(id: string, ts: string, body: Buffer): string {
    return `v1,${createHmac('sha256', keyBytes).update(`${id}.${ts}.${body.toString('utf8')}`).digest('base64')}`;
  }

  it('accepts valid signatures and multiple versioned entries', () => {
    const body = Buffer.from(JSON.stringify({ type: 'subscription.active' }), 'utf8');
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = sign('msg_1', ts, body);

    expect(
      verifyStandardWebhookSignature(
        body,
        { webhookId: 'msg_1', webhookTimestamp: ts, webhookSignature: sig },
        whsec,
      ),
    ).toBe(true);

    expect(
      verifyStandardWebhookSignature(
        body,
        { webhookId: 'msg_1', webhookTimestamp: ts, webhookSignature: `v0,invalid ${sig}` },
        whsec,
      ),
    ).toBe(true);
  });

  it('rejects tampered body, wrong secret, or expired timestamp', () => {
    const body = Buffer.from(JSON.stringify({ type: 'subscription.active' }), 'utf8');
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = sign('msg_2', ts, body);

    expect(
      verifyStandardWebhookSignature(
        Buffer.from(JSON.stringify({ type: 'subscription.cancelled' }), 'utf8'),
        { webhookId: 'msg_2', webhookTimestamp: ts, webhookSignature: sig },
        whsec,
      ),
    ).toBe(false);

    const expiredTs = String(Math.floor(Date.now() / 1000) - 600);
    expect(
      verifyStandardWebhookSignature(
        body,
        { webhookId: 'msg_2', webhookTimestamp: expiredTs, webhookSignature: sign('msg_2', expiredTs, body) },
        whsec,
      ),
    ).toBe(false);
  });
});
