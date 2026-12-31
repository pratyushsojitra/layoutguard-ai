import { timingSafeEqual } from 'node:crypto';
import { Router, type Response } from 'express';
import argon2 from 'argon2';
import type { Pool } from 'pg';
import type { AppEnv } from '@layoutguard/config';
import {
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  tokenOnlySchema,
} from '@layoutguard/contracts';
import { withUser } from '@layoutguard/db';
import { hmacSha256Base64Url, randomToken, sha256Buffer } from '@layoutguard/security';
import { postgresRateLimitMiddleware, PostgresTokenBucketLimiter } from '../lib/rateLimit.js';
import { escapeHtml, type EmailSender } from '../lib/mailer.js';
import { validateBody } from '../middleware/security.js';
import { requireAuth } from '../middleware/auth.js';

async function issueUserSession(
  pool: Pool,
  env: AppEnv,
  res: Response,
  userId: string,
): Promise<string> {
  const rawSession = randomToken(32);
  const sessionHash = sha256Buffer(rawSession);
  const csrfToken = hmacSha256Base64Url(env.SESSION_HASH_PEPPER, rawSession);
  const csrfSecret = sha256Buffer(csrfToken);
  const expiresAt = new Date(Date.now() + 14 * 24 * 3600 * 1000);

  await pool.query('SELECT app.auth_create_session($1, $2, $3, $4)', [
    userId,
    sessionHash,
    csrfSecret,
    expiresAt,
  ]);

  res.cookie(env.SESSION_COOKIE_NAME, rawSession, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/',
    maxAge: 14 * 24 * 3600 * 1000,
  });

  return csrfToken;
}

function safeStateEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function createAuthRouter(pool: Pool, env: AppEnv, mailer: EmailSender): Router {
  const router = Router();
  const signupLimiter = new PostgresTokenBucketLimiter(pool, 5, 5 / 3600);
  const loginLimiter = new PostgresTokenBucketLimiter(pool, 10, 10 / 900);
  const forgotLimiter = new PostgresTokenBucketLimiter(pool, 5, 5 / 3600);

  router.post(
    '/signup',
    postgresRateLimitMiddleware(signupLimiter, (req) => `signup:${req.ip ?? 'unknown'}`, { failClosed: true }),
    validateBody(signupSchema),
    async (req, res) => {
      const { email, password, displayName } = req.body as {
        email: string;
        password: string;
        displayName: string;
      };

      const passwordHash = await argon2.hash(password, {
        type: argon2.argon2id,
        memoryCost: env.ARGON2_MEMORY_KIB,
        timeCost: env.ARGON2_TIME_COST,
        parallelism: env.ARGON2_PARALLELISM,
      });

      const userRes = await pool.query<{ id: string | null }>(
        'SELECT app.auth_register($1, $2, $3) AS id',
        [email, passwordHash, displayName],
      );
      const userId = userRes.rows[0]?.id ?? null;

      if (userId) {
        const rawToken = randomToken(32);
        const tokenHash = sha256Buffer(rawToken);
        const expiresAt = new Date(Date.now() + 24 * 3600 * 1000);
        await pool.query('SELECT app.auth_issue_email_token($1, $2, $3, $4)', [
          userId,
          'verify_email',
          tokenHash,
          expiresAt,
        ]);

        const verifyUrl = `${env.APP_ORIGIN}/verify-email?token=${encodeURIComponent(rawToken)}`;
        try {
          await mailer.send({
            to: email,
            subject: 'Verify your LayoutGuard AI account',
            text: `Verify your email: ${verifyUrl}`,
            html: `<p>Hello ${escapeHtml(displayName)},</p><p>Verify your email: <a href="${escapeHtml(verifyUrl)}">Verify Account</a></p>`,
          });
        } catch (mailErr) {
          req.log.warn({ err: mailErr }, 'signup_verification_email_failed');
        }
      }

      res.status(202).json({
        data: {
          message: 'If this email is eligible, a verification link has been sent.',
        },
        requestId: req.id,
      });
    },
  );

  router.post('/verify-email', validateBody(tokenOnlySchema), async (req, res) => {
    const { token } = req.body as { token: string };
    const tokenHash = sha256Buffer(token);
    const result = await pool.query<{ user_id: string | null }>(
      'SELECT app.auth_verify_email($1) AS user_id',
      [tokenHash],
    );
    const userId = result.rows[0]?.user_id ?? null;
    if (!userId) {
      res.status(400).json({
        error: { code: 'invalid_token', message: 'Invalid or expired token', requestId: req.id },
      });
      return;
    }
    res.json({ data: { verified: true }, requestId: req.id });
  });

  router.post(
    '/resend-verification',
    postgresRateLimitMiddleware(signupLimiter, (req) => `resend:${req.ip ?? 'unknown'}`, { failClosed: true }),
    validateBody(forgotPasswordSchema),
    async (req, res) => {
      const { email } = req.body as { email: string };
      const lookup = await pool.query<{
        id: string;
        email_verified_at: Date | null;
        disabled_at: Date | null;
        display_name: string;
      }>('SELECT id, email_verified_at, disabled_at, display_name FROM app.auth_get_login($1)', [
        email,
      ]);

      const user = lookup.rows[0];
      if (user && !user.disabled_at && !user.email_verified_at) {
        const rawToken = randomToken(32);
        const tokenHash = sha256Buffer(rawToken);
        const expiresAt = new Date(Date.now() + 24 * 3600 * 1000);
        await pool.query('SELECT app.auth_issue_email_token($1, $2, $3, $4)', [
          user.id,
          'verify_email',
          tokenHash,
          expiresAt,
        ]);

        const verifyUrl = `${env.APP_ORIGIN}/verify-email?token=${encodeURIComponent(rawToken)}`;
        try {
          await mailer.send({
            to: email,
            subject: 'Verify your LayoutGuard AI account',
            text: `Verify your email: ${verifyUrl}`,
            html: `<p>Hello ${escapeHtml(user.display_name)},</p><p>Verify your email: <a href="${escapeHtml(verifyUrl)}">Verify Account</a></p>`,
          });
        } catch (mailErr) {
          req.log.warn({ err: mailErr }, 'resend_verification_email_failed');
        }
      }

      res.status(202).json({
        data: { message: 'If this email is awaiting verification, a new link has been sent.' },
        requestId: req.id,
      });
    },
  );

  router.post(
    '/login',
    postgresRateLimitMiddleware(loginLimiter, (req) => {
      const body = req.body as { email?: string } | undefined;
      return `login:${req.ip ?? 'unknown'}:${(body?.email ?? '').toLowerCase()}`;
    }),
    validateBody(loginSchema),
    async (req, res) => {
      const { email, password } = req.body as { email: string; password: string };
      const lookup = await pool.query<{
        id: string;
        password_hash: string;
        email_verified_at: Date | null;
        disabled_at: Date | null;
        display_name: string;
      }>('SELECT id, password_hash, email_verified_at, disabled_at, display_name FROM app.auth_get_login($1)', [
        email,
      ]);

      const user = lookup.rows[0];
      if (!user || user.disabled_at || !user.email_verified_at) {
        res.status(401).json({
          error: { code: 'invalid_credentials', message: 'Invalid email or password', requestId: req.id },
        });
        return;
      }

      const valid = await argon2.verify(user.password_hash, password);
      if (!valid) {
        res.status(401).json({
          error: { code: 'invalid_credentials', message: 'Invalid email or password', requestId: req.id },
        });
        return;
      }

      const csrfToken = await issueUserSession(pool, env, res, user.id);

      res.json({
        data: {
          user: { id: user.id, email, displayName: user.display_name },
          csrfToken,
        },
        requestId: req.id,
      });
    },
  );

  router.post('/logout', requireAuth(pool, env), async (req, res) => {
    const cookies = req.cookies as Record<string, string | undefined>;
    const rawToken = cookies[env.SESSION_COOKIE_NAME];
    if (rawToken) {
      await pool.query('SELECT app.auth_revoke_session($1)', [sha256Buffer(rawToken)]);
    }
    res.clearCookie(env.SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
    });
    res.json({ data: { loggedOut: true }, requestId: req.id });
  });

  router.get('/me', requireAuth(pool, env), async (req, res) => {
    const auth = req.auth!;
    const memberships = await withUser(pool, auth.userId, async (client) => {
      const ws = await client.query<{
        id: string;
        name: string;
        slug: string;
        plan: string;
        timezone: string;
        role: string;
      }>('SELECT id, name, slug, plan, timezone, role FROM app.list_my_workspaces()');
      return ws.rows;
    });

    res.json({
      data: {
        user: { id: auth.userId, email: auth.email, displayName: auth.displayName },
        csrfToken: auth.csrfToken,
        memberships,
      },
      requestId: req.id,
    });
  });

  router.post(
    '/password/forgot',
    postgresRateLimitMiddleware(
      forgotLimiter,
      (req) => {
        const email =
          typeof (req.body as { email?: unknown })?.email === 'string'
            ? (req.body as { email: string }).email.trim().toLowerCase()
            : 'unknown';
        return [`forgot:ip:${req.ip ?? 'unknown'}`, `forgot:email:${email}`];
      },
      { failClosed: true },
    ),
    validateBody(forgotPasswordSchema),
    async (req, res) => {
      const { email } = req.body as { email: string };
      const found = await pool.query<{ id: string | null }>('SELECT app.auth_find_user($1) AS id', [
        email,
      ]);
      const userId = found.rows[0]?.id ?? null;

      if (userId) {
        const rawToken = randomToken(32);
        const expiresAt = new Date(Date.now() + 3600 * 1000);
        await pool.query('SELECT app.auth_issue_email_token($1, $2, $3, $4)', [
          userId,
          'reset_password',
          sha256Buffer(rawToken),
          expiresAt,
        ]);

        const resetUrl = `${env.APP_ORIGIN}/reset-password?token=${encodeURIComponent(rawToken)}`;
        try {
          await mailer.send({
            to: email,
            subject: 'Reset your LayoutGuard AI password',
            text: `Reset password: ${resetUrl}`,
            html: `<p>Reset your password: <a href="${escapeHtml(resetUrl)}">Reset Password</a></p>`,
          });
        } catch (mailErr) {
          req.log.warn({ err: mailErr }, 'forgot_password_email_failed');
        }
      }

      res.status(202).json({
        data: { message: 'If an account exists, a reset link has been sent.' },
        requestId: req.id,
      });
    },
  );

  router.post('/password/reset', validateBody(resetPasswordSchema), async (req, res) => {
    const { token, newPassword } = req.body as { token: string; newPassword: string };
    const passwordHash = await argon2.hash(newPassword, {
      type: argon2.argon2id,
      memoryCost: env.ARGON2_MEMORY_KIB,
      timeCost: env.ARGON2_TIME_COST,
      parallelism: env.ARGON2_PARALLELISM,
    });

    const result = await pool.query<{ user_id: string | null }>(
      'SELECT app.auth_reset_password($1, $2) AS user_id',
      [sha256Buffer(token), passwordHash],
    );
    if (!result.rows[0]?.user_id) {
      res.status(400).json({
        error: { code: 'invalid_token', message: 'Invalid or expired reset token', requestId: req.id },
      });
      return;
    }

    res.json({ data: { reset: true }, requestId: req.id });
  });

  // ---- OAuth Providers & Google Sign-In ----
  router.get('/providers', (_req, res) => {
    res.json({
      data: {
        google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
      },
    });
  });

  router.get('/google', (_req, res) => {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      res.redirect(`${env.APP_ORIGIN}/?authError=google_not_configured`);
      return;
    }
    const state = randomToken(24);
    const redirectUri = env.GOOGLE_REDIRECT_URI ?? `${env.API_ORIGIN}/v1/auth/google/callback`;
    res.cookie('oauth_state', state, {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/v1/auth/google',
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  router.get('/google/callback', async (req, res) => {
    const cookies = req.cookies as Record<string, string | undefined>;
    const expectedState = cookies.oauth_state ?? '';
    res.clearCookie('oauth_state', { path: '/v1/auth/google' });

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';

    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !code || !expectedState || !safeStateEqual(state, expectedState)) {
      res.redirect(`${env.APP_ORIGIN}/?authError=google_oauth_failed`);
      return;
    }

    try {
      const redirectUri = env.GOOGLE_REDIRECT_URI ?? `${env.API_ORIGIN}/v1/auth/google/callback`;
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      if (!tokenRes.ok) {
        res.redirect(`${env.APP_ORIGIN}/?authError=google_token_exchange_failed`);
        return;
      }

      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      if (!tokenJson.access_token) {
        res.redirect(`${env.APP_ORIGIN}/?authError=google_missing_token`);
        return;
      }

      const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      if (!profileRes.ok) {
        res.redirect(`${env.APP_ORIGIN}/?authError=google_profile_failed`);
        return;
      }

      const profile = (await profileRes.json()) as {
        email?: string;
        email_verified?: boolean;
        name?: string;
      };
      if (!profile.email || !profile.email_verified) {
        res.redirect(`${env.APP_ORIGIN}/?authError=google_email_unverified`);
        return;
      }

      const fallbackHash = await argon2.hash(randomToken(32), {
        type: argon2.argon2id,
        memoryCost: env.ARGON2_MEMORY_KIB,
        timeCost: env.ARGON2_TIME_COST,
        parallelism: env.ARGON2_PARALLELISM,
      });

      const userRes = await pool.query<{ id: string; email: string; display_name: string }>(
        'SELECT id, email, display_name FROM app.auth_upsert_oauth_user($1, $2, $3)',
        [profile.email, profile.name ?? profile.email.split('@')[0] ?? 'User', fallbackHash],
      );
      const user = userRes.rows[0];
      if (!user) {
        res.redirect(`${env.APP_ORIGIN}/?authError=google_user_upsert_failed`);
        return;
      }

      await issueUserSession(pool, env, res, user.id);
      res.redirect(`${env.APP_ORIGIN}/`);
    } catch {
      res.redirect(`${env.APP_ORIGIN}/?authError=google_oauth_failed`);
    }
  });

  return router;
}
