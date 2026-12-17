import { describe, expect, it } from 'vitest';
import { loadEnv } from './index.js';

const validBaseEnv = {
  NODE_ENV: 'development',
  DATABASE_URL_API: 'postgresql://ra_dashboard:pw@localhost:5432/layoutguard',
  DATABASE_URL_WORKER: 'postgresql://ra_worker:pw@localhost:5432/layoutguard',
  DATABASE_URL_MIGRATOR: 'postgresql://ra_migrator:pw@localhost:5432/layoutguard',
  APP_ORIGIN: 'http://localhost:5173',
  API_ORIGIN: 'http://localhost:3001',
  SESSION_HASH_PEPPER: 'a'.repeat(32),
  CHANNEL_ENCRYPTION_KEY_V1: Buffer.alloc(32, 1).toString('base64'),
};

describe('loadEnv', () => {
  it('parses a valid development configuration', () => {
    const env = loadEnv(validBaseEnv);
    expect(env.NODE_ENV).toBe('development');
    expect(env.VISION_PROVIDER).toBe('mock');
    expect(env.ARGON2_MEMORY_KIB).toBe(19456);
  });

  it('rejects invalid encryption key length', () => {
    expect(() =>
      loadEnv({
        ...validBaseEnv,
        CHANNEL_ENCRYPTION_KEY_V1: Buffer.alloc(16, 1).toString('base64'),
      }),
    ).toThrow(/CHANNEL_ENCRYPTION_KEY_V1/);
  });

  it('enforces __Host- cookie and https origins in production', () => {
    expect(() =>
      loadEnv({
        ...validBaseEnv,
        NODE_ENV: 'production',
        COOKIE_SECURE: 'true',
        SESSION_COOKIE_NAME: 'session',
        APP_ORIGIN: 'https://app.example.com',
        API_ORIGIN: 'https://api.example.com',
      }),
    ).toThrow(/__Host-/);
  });

  it('requires VISION_API_KEY when VISION_PROVIDER is live', () => {
    expect(() =>
      loadEnv({
        ...validBaseEnv,
        VISION_PROVIDER: 'gemini',
      }),
    ).toThrow(/VISION_API_KEY/);
  });
});
