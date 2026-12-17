import type { Request, Response, NextFunction } from 'express';

interface Bucket {
  tokens: number;
  lastRefillMs: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
  ) {}

  consume(key: string): boolean {
    const now = Date.now();
    const existing = this.buckets.get(key);
    if (!existing) {
      this.buckets.set(key, { tokens: this.capacity - 1, lastRefillMs: now });
      return true;
    }

    const elapsedSec = Math.max(0, (now - existing.lastRefillMs) / 1000);
    const refilled = Math.min(this.capacity, existing.tokens + elapsedSec * this.refillPerSecond);
    if (refilled < 1) {
      existing.tokens = refilled;
      existing.lastRefillMs = now;
      return false;
    }
    existing.tokens = refilled - 1;
    existing.lastRefillMs = now;
    return true;
  }
}

export function rateLimitMiddleware(
  limiter: TokenBucketLimiter,
  keyFn: (req: Request) => string,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = keyFn(req);
    if (!limiter.consume(key)) {
      res.status(429).json({
        error: {
          code: 'rate_limited',
          message: 'Too many requests, please try again later.',
          requestId: req.id ?? 'unknown',
        },
      });
      return;
    }
    next();
  };
}
