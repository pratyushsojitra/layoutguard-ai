export const PINO_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.rawToken',
  '*.csrfSecret',
  '*.secret',
  '*.webhookUrl',
  '*.apiKey',
];

export * from './crypto.js';
export * from './ssrf.js';
