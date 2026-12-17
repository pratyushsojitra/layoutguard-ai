import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AppEnv } from '@layoutguard/config';
import { withTenant } from '@layoutguard/db';
import { getPlanLimits, PLAN_CATALOG, type PaidPlanKey } from '../lib/plans.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateUuidParams } from '../middleware/security.js';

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
        const wsRes = await client.query<{ plan: string; monthly_ai_limit: number }>(
          'SELECT plan, monthly_ai_limit FROM app.workspaces WHERE id = $1',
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

        return {
          plan: limits.key,
          planLabel: limits.label,
          maxPages: limits.maxPages,
          pagesUsed: Number(pagesRes.rows[0]?.count ?? '0'),
          monthlyAiLimit: wsRes.rows[0]?.monthly_ai_limit ?? limits.monthlyAiLimit,
          razorpayConfigured: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
          razorpayKeyId: env.RAZORPAY_KEY_ID ?? null,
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
          'SELECT workspace_id, plan FROM app.billing_mark_order_paid($1, $2)',
          [razorpayOrderId, razorpayPaymentId],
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

    const event = req.body as {
      event?: string;
      payload?: {
        payment?: { entity?: { id?: string; order_id?: string } };
        order?: { entity?: { id?: string } };
      };
    };

    if (event.event === 'payment.captured' || event.event === 'order.paid') {
      const paymentId = event.payload?.payment?.entity?.id ?? '';
      const orderId = event.payload?.payment?.entity?.order_id ?? event.payload?.order?.entity?.id ?? '';
      if (orderId) {
        await pool.query('SELECT app.billing_mark_order_paid($1, $2)', [orderId, paymentId]);
      }
    }

    res.json({ received: true });
  });

  return router;
}
