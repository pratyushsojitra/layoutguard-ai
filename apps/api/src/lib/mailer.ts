import nodemailer from 'nodemailer';
import type { AppEnv } from '@layoutguard/config';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailSender {
  send(msg: EmailMessage): Promise<void>;
}

export function createEmailSender(env: AppEnv): EmailSender {
  if (env.EMAIL_PROVIDER === 'console') {
    return {
      async send(msg) {
        console.log(`[EMAIL:console] to=${msg.to} subject=${msg.subject}\n${msg.text}`);
      },
    };
  }

  if (env.EMAIL_PROVIDER === 'smtp') {
    const transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: false,
    });
    return {
      async send(msg) {
        await transport.sendMail({
          from: env.EMAIL_FROM,
          to: msg.to,
          subject: msg.subject,
          html: msg.html,
          text: msg.text,
        });
      },
    };
  }

  // Resend HTTP API
  return {
    async send(msg) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.EMAIL_API_KEY ?? ''}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: env.EMAIL_FROM,
          to: [msg.to],
          subject: msg.subject,
          html: msg.html,
          text: msg.text,
        }),
      });
      if (!res.ok) {
        throw new Error(`resend_http_${res.status}`);
      }
    },
  };
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
