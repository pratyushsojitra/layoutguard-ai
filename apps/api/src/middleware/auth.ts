import type { Request, Response, NextFunction } from 'express';
import type { Pool } from 'pg';
import type { AppEnv } from '@layoutguard/config';
import { constantTimeEqual, hmacSha256Base64Url, sha256Buffer } from '@layoutguard/security';

export interface AuthUserContext {
  sessionId: string;
  userId: string;
  email: string;
  displayName: string;
  csrfToken: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthUserContext;
    }
  }
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export function requireAuth(pool: Pool, env: AppEnv) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const rawToken = cookies?.[env.SESSION_COOKIE_NAME];
    if (!rawToken) {
      res.status(401).json({
        error: { code: 'unauthorized', message: 'Authentication required', requestId: req.id },
      });
      return;
    }

    const sessionHash = sha256Buffer(rawToken);
    const result = await pool.query<{
      session_id: string;
      user_id: string;
      csrf_secret: Buffer;
      email: string;
      display_name: string;
    }>('SELECT session_id, user_id, csrf_secret, email, display_name FROM app.auth_lookup_session($1)', [
      sessionHash,
    ]);

    const row = result.rows[0];
    if (!row) {
      res.status(401).json({
        error: { code: 'unauthorized', message: 'Invalid or expired session', requestId: req.id },
      });
      return;
    }

    const expectedCsrf = hmacSha256Base64Url(env.SESSION_HASH_PEPPER, rawToken);

    if (STATE_CHANGING_METHODS.has(req.method)) {
      const origin = req.header('origin');
      if (origin !== env.APP_ORIGIN) {
        res.status(403).json({
          error: { code: 'origin_mismatch', message: 'Invalid request origin', requestId: req.id },
        });
        return;
      }

      const suppliedCsrf = req.header('x-csrf-token') ?? '';
      if (!suppliedCsrf || !constantTimeEqual(suppliedCsrf, expectedCsrf)) {
        res.status(403).json({
          error: { code: 'csrf_invalid', message: 'Invalid CSRF token', requestId: req.id },
        });
        return;
      }
    }

    req.auth = {
      sessionId: row.session_id,
      userId: row.user_id,
      email: row.email,
      displayName: row.display_name,
      csrfToken: expectedCsrf,
    };
    next();
  };
}
