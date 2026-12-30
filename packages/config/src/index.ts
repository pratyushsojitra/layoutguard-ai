import { hkdfSync } from 'node:crypto';
import { z } from 'zod';

const booleanStringSchema = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

const base64Bytes32Schema = z.string().refine(
  (value) => {
    try {
      return Buffer.from(value, 'base64').byteLength === 32;
    } catch {
      return false;
    }
  },
  { message: 'Must be a base64-encoded 32-byte key' },
);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT_API: z.coerce.number().int().min(1).max(65535).default(3001),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

    DATABASE_URL_API: z.string().url(),
    DATABASE_URL_WORKER: z.string().url(),
    DATABASE_URL_MIGRATOR: z.string().url(),
    DATABASE_URL_PUBLIC_AUDIT: z.string().url().optional(),

    APP_ORIGIN: z.string().url(),
    API_ORIGIN: z.string().url(),
    SESSION_COOKIE_NAME: z.string().min(1).default('session'),
    COOKIE_SECURE: booleanStringSchema.default('false'),

    SESSION_HASH_PEPPER: z.string().min(32),
    CHANNEL_ENCRYPTION_KEY_V1: base64Bytes32Schema,
    ADMIN_API_TOKEN: z.string().min(32).optional(),
    ADMIN_IP_ALLOWLIST: z.string().optional(),
    METRICS_TOKEN: z.string().min(32).optional(),
    METRICS_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    ALLOW_LOCAL_ARTIFACTS: booleanStringSchema.default('false'),

    EMAIL_PROVIDER: z.enum(['console', 'smtp', 'resend']).default('console'),
    SMTP_HOST: z.string().min(1).default('localhost'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    EMAIL_API_KEY: z.string().optional(),
    EMAIL_FROM: z.string().email().default('alerts@layoutguard.local'),

    ARTIFACT_STORE: z.enum(['local', 'r2']).default('local'),
    ARTIFACT_LOCAL_DIR: z.string().min(1).default('./.data/artifacts'),
    R2_ENDPOINT: z.string().optional(),
    R2_ACCOUNT_ID: z.string().optional(),
    R2_BUCKET: z.string().optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),

    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
    WORKER_MAX_RSS_MB: z.coerce.number().int().min(256).max(16384).default(1536),
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),

    VISION_PROVIDER: z.enum(['mock', 'gemini', 'openai']).default('mock'),
    VISION_MODEL: z.string().min(1).default('gemini-2.5-flash'),
    VISION_API_KEY: z.string().optional(),
    AI_GLOBAL_DAILY_BUDGET_CALLS: z.coerce.number().int().min(0).default(200),

    ARGON2_MEMORY_KIB: z.coerce.number().int().min(19456).default(19456),
    ARGON2_TIME_COST: z.coerce.number().int().min(2).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).default(1),

    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GOOGLE_REDIRECT_URI: z.string().url().optional(),

    RAZORPAY_KEY_ID: z.string().optional(),
    RAZORPAY_KEY_SECRET: z.string().optional(),
    RAZORPAY_WEBHOOK_SECRET: z.string().optional(),

    DODO_ENV: z.enum(['test', 'live']).default('test'),
    DODO_API_URL: z.string().url().optional(),
    DODO_API_KEY: z.string().optional(),
    DODO_WEBHOOK_SECRET: z.string().optional(),
    DODO_PRODUCT_SOLO_ID: z.string().optional(),
    DODO_PRODUCT_AGENCY_ID: z.string().optional(),
    DODO_PRODUCT_TEAM_ID: z.string().optional(),
    SUPPORT_EMAIL: z.string().email().default('support@layoutguard.ai'),
  })
  .superRefine((env, ctx) => {
    // Enforce secure cookie prefix and HTTPS in production so session cookies cannot be leaked over HTTP.
    if (env.NODE_ENV === 'production') {
      if (!env.COOKIE_SECURE) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['COOKIE_SECURE'],
          message: 'COOKIE_SECURE must be true in production',
        });
      }
      if (!env.SESSION_COOKIE_NAME.startsWith('__Host-')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SESSION_COOKIE_NAME'],
          message: 'SESSION_COOKIE_NAME must use __Host- prefix in production',
        });
      }
      if (!env.APP_ORIGIN.startsWith('https://') || !env.API_ORIGIN.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['APP_ORIGIN'],
          message: 'Origins must use https:// in production',
        });
      }
      if (!env.ADMIN_API_TOKEN) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ADMIN_API_TOKEN'],
          message: 'ADMIN_API_TOKEN is required in production',
        });
      }
      if (env.VISION_PROVIDER === 'mock') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VISION_PROVIDER'],
          message: 'VISION_PROVIDER=mock is forbidden in production',
        });
      }
      if (env.EMAIL_PROVIDER === 'console') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['EMAIL_PROVIDER'],
          message: 'EMAIL_PROVIDER=console is forbidden in production',
        });
      }
      if (env.ARTIFACT_STORE === 'local' && !env.ALLOW_LOCAL_ARTIFACTS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ARTIFACT_STORE'],
          message: 'ARTIFACT_STORE=local is forbidden in production unless ALLOW_LOCAL_ARTIFACTS=true',
        });
      }
      if (
        env.SESSION_HASH_PEPPER.includes('replace_with') ||
        env.CHANNEL_ENCRYPTION_KEY_V1 === 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' ||
        (env.ADMIN_API_TOKEN && env.ADMIN_API_TOKEN.includes('replace_with'))
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SESSION_HASH_PEPPER'],
          message: 'Placeholder or low-entropy secrets are forbidden in production',
        });
      }
    }

    if (
      env.ADMIN_API_TOKEN &&
      (env.ADMIN_API_TOKEN === env.SESSION_HASH_PEPPER ||
        env.ADMIN_API_TOKEN === env.CHANNEL_ENCRYPTION_KEY_V1)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ADMIN_API_TOKEN'],
        message: 'ADMIN_API_TOKEN must not equal SESSION_HASH_PEPPER or CHANNEL_ENCRYPTION_KEY_V1',
      });
    }

    if (env.EMAIL_PROVIDER === 'resend' && !env.EMAIL_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EMAIL_API_KEY'],
        message: 'EMAIL_API_KEY is required when EMAIL_PROVIDER=resend',
      });
    }

    if (
      env.ARTIFACT_STORE === 'r2' &&
      (!env.R2_ACCOUNT_ID || !env.R2_BUCKET || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ARTIFACT_STORE'],
        message: 'R2 credentials and bucket are required when ARTIFACT_STORE=r2',
      });
    }

    if (env.VISION_PROVIDER !== 'mock' && !env.VISION_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['VISION_API_KEY'],
        message: 'VISION_API_KEY is required when VISION_PROVIDER is not mock',
      });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

/**
 * Validates environment variables once at process startup and fails fast on misconfiguration.
 */
export function loadEnv(raw: Record<string, string | undefined> = process.env): AppEnv {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

export function deriveSubkey(
  masterSecret: string,
  purpose: 'session_pepper' | 'csrf' | 'admin',
): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(masterSecret, 'utf8'), Buffer.alloc(0), Buffer.from(`layoutguard:${purpose}`, 'utf8'), 32),
  );
}
