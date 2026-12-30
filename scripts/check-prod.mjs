#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { loadEnv } from '../packages/config/dist/index.js';
import { createArtifactStore } from '../packages/browser/dist/index.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const env = loadEnv();

async function main() {
  if (env.VISION_PROVIDER === 'gemini') {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(env.VISION_API_KEY ?? '')}`,
    );
    if (!res.ok) throw new Error(`Gemini list-models failed: ${res.status}`);
    const data = await res.json();
    const names = (data.models ?? []).map((m) => m.name);
    if (!names.some((n) => n.endsWith(env.VISION_MODEL))) {
      throw new Error(`Configured VISION_MODEL ${env.VISION_MODEL} not found in Gemini models`);
    }
  } else if (env.VISION_PROVIDER === 'openai') {
    const res = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${env.VISION_API_KEY ?? ''}` },
    });
    if (!res.ok) throw new Error(`OpenAI list-models failed: ${res.status}`);
    const data = await res.json();
    const ids = (data.data ?? []).map((m) => m.id);
    if (!ids.includes(env.VISION_MODEL)) {
      throw new Error(`Configured VISION_MODEL ${env.VISION_MODEL} not found in OpenAI models`);
    }
  }

  const store = createArtifactStore(env);
  const probe = `check-prod/probe-${Date.now()}.txt`;
  await store.putObject(probe, Buffer.from('ok'), 'text/plain');
  await store.getObject(probe);
  await store.deleteObject(probe);

  if (!env.RAZORPAY_WEBHOOK_SECRET && !env.DODO_WEBHOOK_SECRET) {
    throw new Error('At least one billing webhook secret (RAZORPAY_WEBHOOK_SECRET or DODO_WEBHOOK_SECRET) is required');
  }
  if (env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) {
    const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
    const rzp = await fetch('https://api.razorpay.com/v1/orders?count=1', {
      headers: { Authorization: `Basic ${auth}` },
    });
    if (!rzp.ok) throw new Error(`Razorpay credential check failed: ${rzp.status}`);
  }
  if (env.DODO_API_KEY && env.DODO_WEBHOOK_SECRET) {
    const dodoBase = (
      env.DODO_API_URL ??
      (env.DODO_ENV === 'live' ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com')
    ).replace(/\/+$/, '');
    const dodo = await fetch(`${dodoBase}/products?page_size=1`, {
      headers: { Authorization: `Bearer ${env.DODO_API_KEY}` },
    });
    if (!dodo.ok) throw new Error(`Dodo Payments credential check failed: ${dodo.status}`);
  }

  if (process.env.PREFLIGHT_EMAIL_TO && env.EMAIL_PROVIDER === 'resend' && env.EMAIL_API_KEY) {
    const em = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: process.env.PREFLIGHT_EMAIL_TO,
        subject: 'LayoutGuard AI Preflight Test',
        text: 'Production email preflight check succeeded.',
      }),
    });
    if (!em.ok) throw new Error(`Resend preflight email failed: ${em.status}`);
  }

  console.log('check:prod passed.');
}

main().catch((err) => {
  console.error('check:prod failed:', err);
  process.exit(1);
});
