import type { Request, Response, NextFunction } from 'express';
import { ZodError, z, type ZodSchema } from 'zod';
import type { AppEnv } from '@layoutguard/config';

const uuidSchema = z.string().uuid();

const SSRF_ERROR_CODES = new Set([
  'invalid_url',
  'scheme_blocked',
  'credentials_in_url',
  'host_blocked',
  'ip_literal_blocked',
  'dns_empty',
  'address_blocked',
]);

export class AppHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function securityHeadersMiddleware(env: AppEnv) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    );
    if (env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

/**
 * Validates that named route params are strict UUIDs before hitting PostgreSQL.
 */
export function validateUuidParams(...paramNames: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    for (const name of paramNames) {
      const value = req.params[name];
      if (value !== undefined && !uuidSchema.safeParse(value).success) {
        res.status(400).json({
          error: {
            code: 'invalid_identifier',
            message: `Invalid identifier format for ${name}.`,
            requestId: req.id ?? 'unknown',
          },
        });
        return;
      }
    }
    next();
  };
}

export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const formatted = parsed.error.issues
        .map((issue) => {
          const field = issue.path.join('.');
          return field ? `${field}: ${issue.message}` : issue.message;
        })
        .join('; ');
      res.status(400).json({
        error: {
          code: 'validation_error',
          message: formatted,
          requestId: req.id ?? 'unknown',
        },
      });
      return;
    }
    req.body = parsed.data;
    next();
  };
}

function getPgCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export function errorHandlerMiddleware() {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof AppHttpError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          requestId: req.id ?? 'unknown',
        },
      });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'validation_error',
          message: 'Invalid request payload.',
          requestId: req.id ?? 'unknown',
        },
      });
      return;
    }

    // Map SSRF/URL validation errors to a uniform 400 without leaking internal DNS/IP reasons.
    if (err instanceof Error && SSRF_ERROR_CODES.has(err.message)) {
      res.status(400).json({
        error: {
          code: 'invalid_target_url',
          message: 'Target URL is invalid or not permitted.',
          requestId: req.id ?? 'unknown',
        },
      });
      return;
    }

    const pgCode = getPgCode(err);
    if (pgCode === '23505') {
      res.status(409).json({
        error: {
          code: 'conflict',
          message: 'A matching record already exists.',
          requestId: req.id ?? 'unknown',
        },
      });
      return;
    }
    if (pgCode === '23503' || pgCode === '22P02') {
      res.status(400).json({
        error: {
          code: 'invalid_reference',
          message: 'Referenced resource is invalid or unavailable.',
          requestId: req.id ?? 'unknown',
        },
      });
      return;
    }

    req.log?.error({ err }, 'Unhandled API error');
    res.status(500).json({
      error: {
        code: 'internal_error',
        message: 'An unexpected error occurred.',
        requestId: req.id ?? 'unknown',
      },
    });
  };
}
