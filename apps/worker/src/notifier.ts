import type { Pool } from 'pg';
import nodemailer from 'nodemailer';
import type { AppEnv } from '@layoutguard/config';
import { decryptJson, validateTargetUrl } from '@layoutguard/security';

export class CircuitBreaker {
  private failures = 0;
  private openedAtMs: number | null = null;

  constructor(
    private readonly failureThreshold = 5,
    private readonly cooldownMs = 60_000,
  ) {}

  canExecute(): boolean {
    if (this.openedAtMs === null) return true;
    if (Date.now() - this.openedAtMs >= this.cooldownMs) {
      return true; // half-open probe
    }
    return false;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openedAtMs = null;
  }

  recordFailure(): void {
    this.failures += 1;
    if (this.failures >= this.failureThreshold) {
      this.openedAtMs = Date.now();
    }
  }
}

export function nextRetryDelaySeconds(attempts: number, jitterFactor = 1): number {
  const base = Math.min(30 * Math.pow(2, Math.max(0, attempts - 1)), 3600);
  return Math.round(base * Math.max(0.5, Math.min(1.5, jitterFactor)));
}

export function computeNextUtcDigestTime(now = new Date()): Date {
  const todayEight = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 8, 0, 0, 0),
  );
  if (now.getTime() < todayEight.getTime()) {
    return todayEight;
  }
  return new Date(todayEight.getTime() + 24 * 3600_000);
}

interface ClaimedNotification {
  id: string;
  workspace_id: string;
  incident_id: string;
  channel_id: string;
  payload: {
    title?: string;
    summary?: string;
    severity?: string;
    pageUrl?: string;
    digestDeferred?: boolean;
  };
  attempts: number;
}

export async function processNotificationOutbox(pool: Pool, env: AppEnv): Promise<number> {
  // Reclaim expired sending leases or move >= 8 attempts to dead_letter
  await pool.query(
    `UPDATE app.notifications
     SET status = 'dead_letter', last_error_code = COALESCE(last_error_code, 'max_attempts')
     WHERE attempts >= 8 AND (status = 'retry' OR (status = 'sending' AND lease_expires_at < now()))`,
  );

  // Claim up to 20 notifications without holding a DB transaction during network I/O
  const claimed = await pool.query<ClaimedNotification>(
    `WITH c AS (
       SELECT id FROM app.notifications
       WHERE attempts < 8
         AND ((status IN ('pending', 'retry') AND next_attempt_at <= now())
           OR (status = 'sending' AND lease_expires_at < now()))
       ORDER BY next_attempt_at ASC
       LIMIT 20
       FOR UPDATE SKIP LOCKED
     )
     UPDATE app.notifications n
     SET status = 'sending',
         attempts = n.attempts + 1,
         lease_expires_at = now() + interval '60 seconds'
     FROM c
     WHERE n.id = c.id
     RETURNING n.id, n.workspace_id, n.incident_id, n.channel_id, n.payload, n.attempts`,
  );

  let sentCount = 0;
  for (const notif of claimed.rows) {
    try {
      const chRes = await pool.query<{
        kind: 'email' | 'slack_webhook';
        config_ciphertext: Buffer;
        config_nonce: Buffer;
        enabled: boolean;
        digest_enabled: boolean;
      }>(
        'SELECT kind, config_ciphertext, config_nonce, enabled, digest_enabled FROM app.channels WHERE id = $1 AND workspace_id = $2',
        [notif.channel_id, notif.workspace_id],
      );
      const ch = chRes.rows[0];
      if (!ch || !ch.enabled) {
        await pool.query("UPDATE app.notifications SET status = 'sent', sent_at = now() WHERE id = $1", [
          notif.id,
        ]);
        continue;
      }

      const utcHour = new Date().getUTCHours();
      if (ch.kind === 'email' && ch.digest_enabled && !notif.payload.digestDeferred && utcHour !== 8) {
        const nextDigest = computeNextUtcDigestTime();
        await pool.query(
          `UPDATE app.notifications
           SET status = 'retry',
               attempts = GREATEST(0, attempts - 1),
               payload = payload || '{"digestDeferred":true}'::jsonb,
               next_attempt_at = $2::timestamptz,
               lease_expires_at = NULL
           WHERE id = $1`,
          [notif.id, nextDigest.toISOString()],
        );
        continue;
      }

      const config = decryptJson<{ email?: string; webhookUrl?: string }>(
        ch.config_ciphertext,
        ch.config_nonce,
        env.CHANNEL_ENCRYPTION_KEY_V1,
        `jobwatch:channel-config:v1:${notif.workspace_id}`,
      );

      if (ch.kind === 'email' && config.email) {
        const subject = `[LayoutGuard] ${notif.payload.title ?? 'Visual Regression'}`;
        const text = `${notif.payload.summary ?? ''}\nSeverity: ${notif.payload.severity ?? 'high'}`;
        if (env.EMAIL_PROVIDER === 'console') {
          console.log(`[EMAIL:console] to=${config.email} subject=${subject}\n${text}`);
        } else if (env.EMAIL_PROVIDER === 'smtp') {
          const transport = nodemailer.createTransport({
            host: env.SMTP_HOST,
            port: env.SMTP_PORT,
            secure: false,
          });
          await transport.sendMail({
            from: env.EMAIL_FROM,
            to: config.email,
            subject,
            text,
          });
        } else if (env.EMAIL_PROVIDER === 'resend') {
          const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${env.EMAIL_API_KEY ?? ''}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: env.EMAIL_FROM,
              to: [config.email],
              subject,
              text,
            }),
          });
          if (!res.ok) {
            throw new Error(`resend_http_${res.status}`);
          }
        }
      } else if (ch.kind === 'slack_webhook' && config.webhookUrl) {
        const parsed = new URL(config.webhookUrl);
        if (parsed.hostname !== 'hooks.slack.com') {
          throw new Error('invalid_slack_host');
        }
        await validateTargetUrl(config.webhookUrl);
        const res = await fetch(config.webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          redirect: 'manual',
          body: JSON.stringify({
            text: `*[${(notif.payload.severity ?? 'HIGH').toUpperCase()}]* ${notif.payload.title ?? 'Regression'}\n${notif.payload.summary ?? ''}`,
          }),
        });
        if (!res.ok) {
          throw new Error(`slack_http_${res.status}`);
        }
      }

      await pool.query(
        "UPDATE app.notifications SET status = 'sent', sent_at = now(), lease_expires_at = NULL WHERE id = $1",
        [notif.id],
      );
      sentCount += 1;
    } catch (err: unknown) {
      const code = err instanceof Error ? err.message.slice(0, 60) : 'delivery_error';
      const delaySec = nextRetryDelaySeconds(notif.attempts, 0.5 + Math.random());
      await pool.query(
        `UPDATE app.notifications
         SET status = CASE WHEN attempts >= 8 THEN 'dead_letter' ELSE 'retry' END,
             next_attempt_at = now() + make_interval(secs => $2),
             lease_expires_at = NULL,
             last_error_code = $3
         WHERE id = $1`,
        [notif.id, delaySec, code],
      );
    }
  }

  return sentCount;
}
