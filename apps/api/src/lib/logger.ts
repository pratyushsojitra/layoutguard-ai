import { pino } from 'pino';
import { PINO_REDACT_PATHS } from '@layoutguard/security';

export function createLogger(level: string) {
  return pino({
    level,
    redact: {
      paths: PINO_REDACT_PATHS,
      censor: '[REDACTED]',
    },
  });
}
