import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AppEnv } from '@layoutguard/config';
import { withTenant } from '@layoutguard/db';
import { verifyStandardWebhookSignature } from '@layoutguard/security';
import { getPlanLimits, PLAN_CATALOG, type PaidPlanKey } from '../lib/plans.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateUuidParams } from '../middleware/security.js';

export interface InvoicePdfData {
  invoice_number: string;
  workspace_name: string;
  gstin: string | null;
  plan: string;
  subtotal_paise: number;
  gst_paise: number;
  total_paise: number;
  currency: string;
  issued_at: string;
}

export function buildInvoicePdfBuffer(inv: InvoicePdfData): Buffer {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const lines = [
    `LayoutGuard AI - Tax Invoice`,
    `Invoice Number: ${inv.invoice_number}`,
    `Issued At: ${inv.issued_at}`,
    `Workspace: ${inv.workspace_name}`,
    `Customer GSTIN: ${inv.gstin ?? 'Unregistered'}`,
    `Plan: ${inv.plan.toUpperCase()}`,
    `Subtotal: ${(inv.subtotal_paise / 100).toFixed(2)} ${inv.currency}`,
    `GST (18%): ${(inv.gst_paise / 100).toFixed(2)} ${inv.currency}`,
    `Total Paid: ${(inv.total_paise / 100).toFixed(2)} ${inv.currency}`,
  ];
  const textOps = lines
    .map((line, i) => `BT /F1 12 Tf 50 ${740 - i * 24} Td (${esc(line)}) Tj ET`)
    .join('\n');
  const stream = Buffer.from(textOps, 'utf8');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${stream.length} >> stream\n${textOps}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

const createOrderSchema = z
  .object({
    plan: z.enum(['solo', 'agency', 'team']),
  })
  .strict();

const verifyPaymentSchema = z
  .object({
    razorpayOrderId: z.string().min(1).max(128),
    razorpayPaymentId: z.string().min(1).max(128),
    razorpaySignature: z.string().min(1).max(256),
  })
  .strict();

export function verifyHmacHex(payload: string | Buffer, secret: string, signatureHex: string): boolean {
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const bufA = Buffer.from(expected, 'utf8');
  const bufB = Buffer.from(signatureHex.trim(), 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function resolveDodoApiUrl(env: AppEnv): string {
  if (env.DODO_API_URL) return env.DODO_API_URL.replace(/\/+$/, '');
  return env.DODO_ENV === 'live'
    ? 'https://live.dodopayments.com'
    : 'https://test.dodopayments.com';
}

export function createBillingRouter(pool: Pool, env: AppEnv): Router {
  const router = Router();

  router.get(
    '/v1/workspaces/:wid/billing',
    requireAuth(pool, env),
    validateUuidParams('wid'),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const data = await withTenant(pool, auth.userId, wid, async (client) => {
        const wsRes = await client.query<{
          plan: string;
          monthly_ai_limit: number;
          gstin: string | null;
          billing_state: string | null;
        }>(
          'SELECT plan, monthly_ai_limit, gstin, billing_state FROM app.workspaces WHERE id = $1',
          [wid],
        );
        const pagesRes = await client.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM app.monitored_pages WHERE workspace_id = $1',
          [wid],
        );
        const ordersRes = await client.query<{
          id: string;
          plan: string;
          razorpay_order_id: string;
          amount_paise: number;
          currency: string;
          status: string;
          created_at: string;
          paid_at: string | null;
        }>(
          `SELECT id, plan, razorpay_order_id, amount_paise, currency, status, created_at, paid_at
           FROM app.billing_orders
           WHERE workspace_id = $1
           ORDER BY created_at DESC
           LIMIT 20`,
          [wid],
        );

        const currentPlan = wsRes.rows[0]?.plan ?? 'starter';
        const limits = getPlanLimits(currentPlan);
        const dodoCustRes = await client.query<{ has_dodo_customer: boolean }>(
          `SELECT EXISTS(
             SELECT 1 FROM app.billing_subscriptions
             WHERE workspace_id = $1 AND dodo_customer_id IS NOT NULL
           ) AS has_dodo_customer`,
          [wid],
        );

        return {
          plan: limits.key,
          planLabel: limits.label,
          maxPages: limits.maxPages,
          pagesUsed: Number(pagesRes.rows[0]?.count ?? '0'),
          monthlyAiLimit: wsRes.rows[0]?.monthly_ai_limit ?? limits.monthlyAiLimit,
          gstin: wsRes.rows[0]?.gstin ?? null,
          billingState: wsRes.rows[0]?.billing_state ?? null,
          razorpayConfigured: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
          razorpayKeyId: env.RAZORPAY_KEY_ID ?? null,
          dodoConfigured: Boolean(env.DODO_API_KEY),
          hasDodoCustomer: Boolean(dodoCustRes.rows[0]?.has_dodo_customer),
          plans: [PLAN_CATALOG.solo, PLAN_CATALOG.agency, PLAN_CATALOG.team],
          orders: ordersRes.rows,
        };
      });

      res.json({ data, requestId: req.id });
    },
  );

  router.post(
    '/v1/workspaces/:wid/billing/razorpay/order',
    requireAuth(pool, env),
    validateUuidParams('wid'),
    validateBody(createOrderSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const { plan } = req.body as { plan: PaidPlanKey };

      if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
        res.status(503).json({
          error: {
            code: 'razorpay_not_configured',
            message: 'Razorpay is not configured yet (set RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET in .env).',
            requestId: req.id,
          },
        });
        return;
      }

      const selected = PLAN_CATALOG[plan];
      const authHeader = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: selected.priceInrPaise,
          currency: 'INR',
          receipt: `lg_${wid.slice(0, 8)}_${Date.now()}`,
          notes: { workspaceId: wid, plan },
        }),
      });

      if (!rzpRes.ok) {
        res.status(502).json({
          error: {
            code: 'razorpay_order_failed',
            message: `Razorpay order creation failed (${rzpRes.status})`,
            requestId: req.id,
          },
        });
        return;
      }

      const rzpOrder = (await rzpRes.json()) as { id: string; amount: number; currency: string };

      await withTenant(pool, auth.userId, wid, async (client) => {
        await client.query(
          `INSERT INTO app.billing_orders
             (workspace_id, plan, provider, razorpay_order_id, amount_paise, currency, created_by)
           VALUES ($1, $2, 'razorpay', $3, $4, $5, $6)`,
          [wid, plan, rzpOrder.id, rzpOrder.amount, rzpOrder.currency, auth.userId],
        );
      });

      res.status(201).json({
        data: {
          orderId: rzpOrder.id,
          amount: rzpOrder.amount,
          currency: rzpOrder.currency,
          keyId: env.RAZORPAY_KEY_ID,
          plan,
          planLabel: selected.label,
        },
        requestId: req.id,
      });
    },
  );

  router.post(
    '/v1/workspaces/:wid/billing/razorpay/verify',
    requireAuth(pool, env),
    validateUuidParams('wid'),
    validateBody(verifyPaymentSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body as {
        razorpayOrderId: string;
        razorpayPaymentId: string;
        razorpaySignature: string;
      };

      if (!env.RAZORPAY_KEY_SECRET) {
        res.status(503).json({
          error: { code: 'razorpay_not_configured', message: 'Razorpay is not configured.', requestId: req.id },
        });
        return;
      }

      const valid = verifyHmacHex(
        `${razorpayOrderId}|${razorpayPaymentId}`,
        env.RAZORPAY_KEY_SECRET,
        razorpaySignature,
      );
      if (!valid) {
        res.status(400).json({
          error: { code: 'invalid_signature', message: 'Razorpay payment signature verification failed.', requestId: req.id },
        });
        return;
      }

      const upgraded = await withTenant(pool, auth.userId, wid, async (client) => {
        const r = await client.query<{ workspace_id: string; plan: string }>(
          'SELECT workspace_id, plan FROM app.billing_mark_order_paid($1, $2, $3::uuid, NULL, NULL)',
          [razorpayOrderId, razorpayPaymentId, wid],
        );
        return r.rows[0] ?? null;
      });

      if (!upgraded || upgraded.workspace_id !== wid) {
        res.status(404).json({
          error: { code: 'order_not_found', message: 'Billing order not found for workspace.', requestId: req.id },
        });
        return;
      }

      res.json({ data: { upgraded: true, plan: upgraded.plan }, requestId: req.id });
    },
  );

  router.get(
    '/v1/workspaces/:wid/billing/history',
    requireAuth(pool, env),
    validateUuidParams('wid'),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const history = await withTenant(pool, auth.userId, wid, async (client) => {
        const invoices = await client.query(
          `SELECT id, invoice_number, gstin, plan, subtotal_paise, gst_paise, total_paise, currency, issued_at
           FROM app.billing_invoices WHERE workspace_id = $1 ORDER BY issued_at DESC LIMIT 50`,
          [wid],
        );
        const subscriptions = await client.query(
          `SELECT id, razorpay_subscription_id, plan, status, current_start, current_end, created_at
           FROM app.billing_subscriptions WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 10`,
          [wid],
        );
        return { invoices: invoices.rows, subscriptions: subscriptions.rows };
      });
      res.json({ data: history, requestId: req.id });
    },
  );

  router.get(
    '/v1/workspaces/:wid/billing/invoices/:invoiceId/pdf',
    requireAuth(pool, env),
    validateUuidParams('wid', 'invoiceId'),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const invoiceId = req.params.invoiceId ?? '';
      const auth = req.auth!;
      const row = await withTenant(pool, auth.userId, wid, async (client) => {
        const r = await client.query<InvoicePdfData>(
          `SELECT i.invoice_number, w.name AS workspace_name, i.gstin, i.plan,
                  i.subtotal_paise, i.gst_paise, i.total_paise, i.currency, i.issued_at::text
           FROM app.billing_invoices i
           JOIN app.workspaces w ON w.id = i.workspace_id
           WHERE i.id = $1 AND i.workspace_id = $2`,
          [invoiceId, wid],
        );
        return r.rows[0] ?? null;
      });
      if (!row) {
        res.status(404).json({ error: { code: 'not_found', message: 'Invoice not found', requestId: req.id } });
        return;
      }
      const pdf = buildInvoicePdfBuffer(row);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${row.invoice_number}.pdf"`);
      res.send(pdf);
    },
  );

  router.post(
    '/v1/workspaces/:wid/billing/subscribe',
    requireAuth(pool, env),
    validateUuidParams('wid'),
    validateBody(createOrderSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const { plan } = req.body as { plan: PaidPlanKey };
      if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
        res.status(503).json({
          error: { code: 'billing_unconfigured', message: 'Razorpay credentials are not configured.', requestId: req.id },
        });
        return;
      }
      const planIdMap: Record<PaidPlanKey, string | undefined> = {
        solo: process.env.RAZORPAY_PLAN_SOLO,
        agency: process.env.RAZORPAY_PLAN_AGENCY,
        team: process.env.RAZORPAY_PLAN_TEAM,
      };
      const razorpayPlanId = planIdMap[plan];
      if (!razorpayPlanId) {
        res.status(503).json({
          error: { code: 'billing_plan_unconfigured', message: `RAZORPAY_PLAN_${plan.toUpperCase()} is not set.`, requestId: req.id },
        });
        return;
      }

      const authHeader = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
      const rzpRes = await fetch('https://api.razorpay.com/v1/subscriptions', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          plan_id: razorpayPlanId,
          total_count: 120,
          customer_notify: 1,
          notes: { workspaceId: wid, plan },
        }),
      });
      if (!rzpRes.ok) {
        res.status(502).json({
          error: { code: 'razorpay_error', message: 'Failed to create Razorpay subscription.', requestId: req.id },
        });
        return;
      }
      const subData = (await rzpRes.json()) as { id: string; short_url?: string };
      await withTenant(pool, auth.userId, wid, async (client) => {
        await client.query(
          `INSERT INTO app.billing_subscriptions (workspace_id, razorpay_subscription_id, plan, status)
           VALUES ($1, $2, $3, 'created')
           ON CONFLICT (razorpay_subscription_id) DO NOTHING`,
          [wid, subData.id, plan],
        );
      });
      res.json({
        data: { subscriptionId: subData.id, shortUrl: subData.short_url ?? null, keyId: env.RAZORPAY_KEY_ID },
        requestId: req.id,
      });
    },
  );

  router.post(
    '/v1/workspaces/:wid/billing/profile',
    requireAuth(pool, env),
    validateUuidParams('wid'),
    validateBody(
      z.object({
        gstin: z
          .string()
          .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/)
          .nullable()
          .optional(),
        billingState: z.string().trim().min(2).max(64),
      }).strict(),
    ),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const body = req.body as { gstin?: string | null; billingState: string };
      await withTenant(pool, auth.userId, wid, async (client) => {
        await client.query(
          `UPDATE app.workspaces SET gstin = $2, billing_state = $3 WHERE id = $1`,
          [wid, body.gstin ?? null, body.billingState],
        );
      });
      res.json({ data: { updated: true }, requestId: req.id });
    },
  );

  router.post('/v1/webhooks/razorpay', async (req, res) => {
    if (!env.RAZORPAY_WEBHOOK_SECRET) {
      res.status(503).json({ error: { code: 'webhook_not_configured', message: 'Webhook secret not configured' } });
      return;
    }

    const signature = req.header('x-razorpay-signature') ?? '';
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!rawBody || !signature || !verifyHmacHex(rawBody, env.RAZORPAY_WEBHOOK_SECRET, signature)) {
      res.status(401).json({ error: { code: 'invalid_signature', message: 'Invalid webhook signature' } });
      return;
    }

    const eventId =
      req.header('x-razorpay-event-id') ||
      createHash('sha256').update(rawBody).digest('hex');

    const event = req.body as {
      event?: string;
      payload?: {
        payment?: { entity?: { id?: string; order_id?: string; amount?: number; currency?: string } };
        order?: { entity?: { id?: string; amount?: number; currency?: string } };
        subscription?: {
          entity?: {
            id?: string;
            status?: string;
            current_start?: number;
            current_end?: number;
            notes?: { workspaceId?: string; plan?: string };
          };
        };
        refund?: { entity?: { payment_id?: string; amount?: number } };
      };
    };

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const dedupe = await client.query<{ event_id: string }>(
        `INSERT INTO app.billing_webhook_events (event_id, event_type)
         VALUES ($1, $2)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [eventId, event.event ?? 'unknown'],
      );
      if (dedupe.rows.length === 0) {
        await client.query('COMMIT');
        res.json({ received: true, duplicate: true });
        return;
      }

      if (event.event === 'payment.captured' || event.event === 'order.paid') {
        const paymentId = event.payload?.payment?.entity?.id ?? '';
        const orderId = event.payload?.payment?.entity?.order_id ?? event.payload?.order?.entity?.id ?? '';
        const amount = event.payload?.payment?.entity?.amount ?? event.payload?.order?.entity?.amount ?? null;
        const currency = event.payload?.payment?.entity?.currency ?? event.payload?.order?.entity?.currency ?? null;
        if (orderId) {
          await client.query('SELECT app.billing_mark_order_paid($1, $2, NULL, $3, $4)', [
            orderId,
            paymentId,
            amount,
            currency,
          ]);
        }
      } else if (
        event.event === 'subscription.activated' ||
        event.event === 'subscription.charged'
      ) {
        const sub = event.payload?.subscription?.entity;
        if (sub?.id) {
          const endIso = sub.current_end ? new Date(sub.current_end * 1000).toISOString() : null;
          const startIso = sub.current_start ? new Date(sub.current_start * 1000).toISOString() : null;
          const fallbackWs = sub.notes?.workspaceId ?? null;
          const fallbackPlan = sub.notes?.plan ?? 'solo';
          await client.query(
            'SELECT * FROM app.billing_webhook_activate_subscription($1, $2::timestamptz, $3::timestamptz, $4::uuid, $5)',
            [sub.id, startIso, endIso, fallbackWs, fallbackPlan],
          );
        }
      } else if (event.event === 'subscription.cancelled') {
        const subId = event.payload?.subscription?.entity?.id;
        if (subId) {
          await client.query('SELECT app.billing_webhook_cancel_subscription($1)', [subId]);
        }
      } else if (event.event === 'subscription.halted' || event.event === 'subscription.completed') {
        const subId = event.payload?.subscription?.entity?.id;
        if (subId) {
          await client.query('SELECT app.billing_webhook_expire_subscription($1)', [subId]);
        }
      } else if (event.event === 'payment.failed') {
        const orderId = event.payload?.payment?.entity?.order_id ?? null;
        const subId = event.payload?.subscription?.entity?.id ?? null;
        if (orderId || subId) {
          await client.query('SELECT app.billing_webhook_payment_failed($1, $2)', [orderId, subId]);
        }
      } else if (event.event === 'refund.created') {
        const paymentId = event.payload?.refund?.entity?.payment_id;
        const refundAmount = event.payload?.refund?.entity?.amount ?? 0;
        if (paymentId) {
          await client.query('SELECT app.billing_webhook_process_refund($1, $2)', [paymentId, refundAmount]);
        }
      }

      await client.query('COMMIT');
      res.json({ received: true });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      res.status(500).json({ error: { code: 'webhook_processing_failed', message: (err as Error).message } });
    } finally {
      client.release();
    }
  });

  router.post(
    '/v1/workspaces/:wid/billing/dodo/checkout',
    requireAuth(pool, env),
    validateUuidParams('wid'),
    validateBody(createOrderSchema),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      const { plan } = req.body as { plan: PaidPlanKey };

      const productMap: Record<PaidPlanKey, string | undefined> = {
        solo: env.DODO_PRODUCT_SOLO_ID,
        agency: env.DODO_PRODUCT_AGENCY_ID,
        team: env.DODO_PRODUCT_TEAM_ID,
      };
      const productId = productMap[plan];
      if (!env.DODO_API_KEY || !productId) {
        res.status(503).json({
          error: {
            code: 'dodo_not_configured',
            message: `Dodo Payments is not configured for plan "${plan}" (set DODO_API_KEY and DODO_PRODUCT_${plan.toUpperCase()}_ID).`,
            requestId: req.id,
          },
        });
        return;
      }

      const dodoRes = await fetch(`${resolveDodoApiUrl(env)}/checkouts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.DODO_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          product_cart: [{ product_id: productId, quantity: 1 }],
          customer: { email: auth.email, name: auth.displayName },
          return_url: `${env.APP_ORIGIN}/?billing=success`,
          metadata: { workspaceId: wid, plan },
        }),
      });

      if (!dodoRes.ok) {
        res.status(502).json({
          error: {
            code: 'dodo_checkout_failed',
            message: `Dodo checkout creation failed (${dodoRes.status})`,
            requestId: req.id,
          },
        });
        return;
      }

      const data = (await dodoRes.json()) as { session_id?: string; checkout_url?: string };
      if (!data.session_id || !data.checkout_url) {
        res.status(502).json({
          error: {
            code: 'dodo_invalid_response',
            message: 'Dodo checkout did not return session_id and checkout_url.',
            requestId: req.id,
          },
        });
        return;
      }

      await withTenant(pool, auth.userId, wid, async (client) => {
        await client.query(
          `INSERT INTO app.billing_subscriptions
             (workspace_id, provider, dodo_checkout_session_id, plan, status)
           VALUES ($1, 'dodo', $2, $3, 'created')
           ON CONFLICT (dodo_checkout_session_id) WHERE dodo_checkout_session_id IS NOT NULL DO NOTHING`,
          [wid, data.session_id, plan],
        );
      });

      res.status(201).json({
        data: { sessionId: data.session_id, checkoutUrl: data.checkout_url },
        requestId: req.id,
      });
    },
  );

  router.post(
    '/v1/workspaces/:wid/billing/dodo/portal',
    requireAuth(pool, env),
    validateUuidParams('wid'),
    async (req, res) => {
      const wid = req.params.wid ?? '';
      const auth = req.auth!;
      if (!env.DODO_API_KEY) {
        res.status(503).json({
          error: {
            code: 'dodo_not_configured',
            message: 'Dodo Payments is not configured.',
            requestId: req.id,
          },
        });
        return;
      }

      const customerId = await withTenant(pool, auth.userId, wid, async (client) => {
        const r = await client.query<{ dodo_customer_id: string }>(
          `SELECT dodo_customer_id
           FROM app.billing_subscriptions
           WHERE workspace_id = $1 AND dodo_customer_id IS NOT NULL
           ORDER BY updated_at DESC
           LIMIT 1`,
          [wid],
        );
        return r.rows[0]?.dodo_customer_id ?? null;
      });

      if (!customerId) {
        res.status(404).json({
          error: {
            code: 'no_dodo_customer',
            message: 'No Dodo Payments customer record found for this workspace.',
            requestId: req.id,
          },
        });
        return;
      }

      const portalRes = await fetch(
        `${resolveDodoApiUrl(env)}/customers/${encodeURIComponent(customerId)}/customer-portal/session`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.DODO_API_KEY}`,
            'Content-Type': 'application/json',
          },
        },
      );

      if (!portalRes.ok) {
        res.status(502).json({
          error: {
            code: 'dodo_portal_failed',
            message: `Dodo portal session failed (${portalRes.status})`,
            requestId: req.id,
          },
        });
        return;
      }

      const portalData = (await portalRes.json()) as { link?: string };
      if (!portalData.link) {
        res.status(502).json({
          error: {
            code: 'dodo_invalid_portal_response',
            message: 'Dodo portal response missing link.',
            requestId: req.id,
          },
        });
        return;
      }

      res.json({ data: { link: portalData.link }, requestId: req.id });
    },
  );

  router.post('/v1/webhooks/dodo', async (req, res) => {
    if (!env.DODO_WEBHOOK_SECRET) {
      res.status(503).json({
        error: { code: 'webhook_not_configured', message: 'Dodo webhook secret not configured' },
      });
      return;
    }

    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    const webhookId = req.header('webhook-id');
    const webhookTimestamp = req.header('webhook-timestamp');
    const webhookSignature = req.header('webhook-signature');

    if (
      !rawBody ||
      !verifyStandardWebhookSignature(
        rawBody,
        { webhookId, webhookTimestamp, webhookSignature },
        env.DODO_WEBHOOK_SECRET,
      )
    ) {
      res.status(401).json({
        error: { code: 'invalid_signature', message: 'Invalid Dodo webhook signature' },
      });
      return;
    }

    const payload = req.body as {
      type?: string;
      data?: {
        subscription_id?: string;
        checkout_session_id?: string;
        customer_id?: string;
        customer?: { customer_id?: string };
        next_billing_date?: string;
        expires_at?: string;
        current_period_end?: string;
      };
    };

    const eventType = payload.type ?? 'unknown';
    const d = payload.data ?? {};
    const subId = d.subscription_id ?? null;
    const checkoutSessionId = d.checkout_session_id ?? null;
    const customerId = d.customer?.customer_id ?? d.customer_id ?? null;
    const periodEnd = d.next_billing_date ?? d.current_period_end ?? d.expires_at ?? null;
    const dedupeKey = `dodo:${webhookId}`;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const dedupe = await client.query<{ event_id: string }>(
        `INSERT INTO app.billing_webhook_events (event_id, event_type)
         VALUES ($1, $2)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [dedupeKey, eventType],
      );
      if (dedupe.rows.length === 0) {
        await client.query('COMMIT');
        res.json({ received: true, duplicate: true });
        return;
      }

      if (eventType === 'subscription.active' || eventType === 'subscription.renewed') {
        await client.query(
          'SELECT * FROM app.billing_dodo_activate_subscription($1, $2, $3, $4::timestamptz)',
          [checkoutSessionId, subId, customerId, periodEnd],
        );
      } else if (eventType === 'subscription.cancelled' || eventType === 'subscription.canceled') {
        if (subId) {
          await client.query('SELECT app.billing_dodo_cancel_subscription($1)', [subId]);
        }
      } else if (
        eventType === 'subscription.on_hold' ||
        eventType === 'subscription.failed' ||
        eventType === 'payment.failed'
      ) {
        if (subId) {
          await client.query('SELECT app.billing_dodo_past_due_subscription($1)', [subId]);
        }
      } else if (
        eventType === 'subscription.expired' ||
        eventType === 'payment.refunded' ||
        eventType === 'refund.succeeded'
      ) {
        await client.query(
          'SELECT app.billing_dodo_expire_or_refund_subscription($1, $2, $3)',
          [subId, customerId, eventType],
        );
      }

      await client.query('COMMIT');
      res.json({ received: true });
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => {});
      const message = err instanceof Error ? err.message : 'Dodo webhook processing failed';
      res.status(500).json({ error: { code: 'webhook_processing_failed', message } });
    } finally {
      client.release();
    }
  });

  return router;
}
