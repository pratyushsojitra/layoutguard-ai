import { describe, it, expect, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { createApp } from './app.js';
import { buildInvoicePdfBuffer } from './routes/billing.js';

function signWebhook(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

describe('Phase 5: Razorpay billing webhook idempotency & GST invoice PDF', () => {
  it('deduplicates repeated webhook event_id and verifies amount/currency on payment.captured', async () => {
    const seenEvents = new Set<string>();
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes('INSERT INTO app.billing_webhook_events')) {
        const id = String(params?.[0] ?? '');
        if (seenEvents.has(id)) return { rows: [] };
        seenEvents.add(id);
        return { rows: [{ event_id: id }] };
      }
      return { rows: [] };
    });
    const mockPool = {
      query: mockQuery,
      connect: vi.fn(async () => ({ query: mockQuery, release: () => undefined })),
    };

    const env = {
      NODE_ENV: 'test',
      PORT_API: 4000,
      LOG_LEVEL: 'silent',
      APP_ORIGIN: 'http://localhost:5173',
      DATABASE_URL_API: 'postgres://localhost/test',
      DATABASE_URL_WORKER: 'postgres://localhost/test',
      SESSION_HASH_PEPPER: 'a'.repeat(44),
      CHANNEL_ENCRYPTION_KEY_V1: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      EMAIL_PROVIDER: 'console',
      SMTP_HOST: 'localhost',
      SMTP_PORT: 1025,
      EMAIL_FROM: 'alerts@layoutguard.local',
      ARTIFACT_STORE: 'local',
      ARTIFACT_LOCAL_DIR: './tmp',
      VISION_PROVIDER: 'mock',
      VISION_MODEL: 'gemini-2.5-flash',
      AI_GLOBAL_DAILY_BUDGET_CALLS: 200,
      ARGON2_MEMORY_KIB: 19456,
      ARGON2_TIME_COST: 2,
      ARGON2_PARALLELISM: 1,
      WORKER_CONCURRENCY: 1,
      WORKER_MAX_RSS_MB: 1536,
      TRUSTED_PROXY_HOPS: 1,
      RAZORPAY_WEBHOOK_SECRET: 'whsec_test_123',
    };

    const app = createApp({
      env: env as never,
      dashboardPool: mockPool as never,
      publicAuditPool: mockPool as never,
      mailer: { send: vi.fn() } as never,
      artifacts: {} as never,
    });

    const payload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_123',
            order_id: 'order_123',
            amount: 249900,
            currency: 'INR',
          },
        },
      },
    });
    const sig = signWebhook(payload, 'whsec_test_123');

    const res1 = await request(app)
      .post('/v1/webhooks/razorpay')
      .set('x-razorpay-signature', sig)
      .set('x-razorpay-event-id', 'evt_unique_1')
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(res1.status).toBe(200);
    expect(res1.body.received).toBe(true);
    const markCall = queries.find((q) => q.sql.includes('billing_mark_order_paid'));
    expect(markCall?.params).toEqual(['order_123', 'pay_123', 249900, 'INR']);

    const res2 = await request(app)
      .post('/v1/webhooks/razorpay')
      .set('x-razorpay-signature', sig)
      .set('x-razorpay-event-id', 'evt_unique_1')
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(res2.status).toBe(200);
    expect(res2.body.duplicate).toBe(true);
  });

  it('generates a valid PDF buffer for GST invoices', () => {
    const pdf = buildInvoicePdfBuffer({
      invoice_number: 'LG-2026-00001',
      workspace_name: 'Acme QA',
      gstin: '27ABCDE1234F1Z5',
      plan: 'solo',
      subtotal_paise: 211780,
      gst_paise: 38120,
      total_paise: 249900,
      currency: 'INR',
      issued_at: '2026-01-01T00:00:00Z',
    });
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdf.toString('utf8')).toContain('LG-2026-00001');
  });
});
