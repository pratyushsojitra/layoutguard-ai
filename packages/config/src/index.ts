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

    EMAIL_PROVIDER: z.enum(['console', 'smtp', 'resend']).default('smtp'),
    SMTP_HOST: z.string().min(1).default('localhost'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    EMAIL_API_KEY: z.string().optional(),
    EMAIL_FROM: z.string().email().default('alerts@layoutguard.local'),

    ARTIFACT_STORE: z.enum(['local', 'r2']).default('local'),
    ARTIFACT_LOCAL_DIR: z.string().min(1).default('./.data/artifacts'),
    R2_ACCOUNT_ID: z.string().optional(),
    R2_BUCKET: z.string().optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),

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
