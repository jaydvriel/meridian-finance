import type { Request, Response } from 'express';

export interface AuthRateLimiterOptions {
  maxAttempts?: number;
  windowMs?: number;
}

export interface AuthRateLimiter {
  check(req: Request, res?: Response): boolean;
  recordFailure(req: Request): void;
  reset(req: Request): void;
}

function getClientIpKey(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createAuthRateLimiter(options: AuthRateLimiterOptions = {}): AuthRateLimiter {
  const maxAttempts = options.maxAttempts ?? 5;
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const failureTimestamps = new Map<string, number[]>();

  function getActiveFailures(key: string, now: number): number[] {
    const existing = failureTimestamps.get(key);
    if (!existing || existing.length === 0) {
      return [];
    }
    const cutoff = now - windowMs;
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      failureTimestamps.delete(key);
    } else if (active.length !== existing.length) {
      failureTimestamps.set(key, active);
    }
    return active;
  }

  function pruneStaleEntries(now: number): void {
    if (failureTimestamps.size <= 500) {
      return;
    }
    const cutoff = now - windowMs;
    for (const [key, timestamps] of failureTimestamps.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        failureTimestamps.delete(key);
      } else if (active.length !== timestamps.length) {
        failureTimestamps.set(key, active);
      }
    }
  }

  return {
    check(req: Request, res?: Response): boolean {
      const now = Date.now();
      const key = getClientIpKey(req);
      const active = getActiveFailures(key, now);

      if (active.length >= maxAttempts) {
        const oldestRelevant = active[active.length - maxAttempts] ?? active[0];
        const retryAfterMs = Math.max(1000, oldestRelevant + windowMs - now);
        const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
        const targetRes = res ?? req.res;

        if (targetRes) {
          targetRes.setHeader('Retry-After', String(retryAfterSeconds));
          targetRes.status(429).json({
            error: 'RATE_LIMITED',
            message: `Too many failed sign-in attempts. Please wait ${retryAfterSeconds} seconds before trying again.`,
            retryAfterSeconds,
          });
        }
        return false;
      }

      return true;
    },

    recordFailure(req: Request): void {
      const now = Date.now();
      const key = getClientIpKey(req);
      const active = getActiveFailures(key, now);
      active.push(now);
      failureTimestamps.set(key, active);
      pruneStaleEntries(now);
    },

    reset(req: Request): void {
      const key = getClientIpKey(req);
      failureTimestamps.delete(key);
    },
  };
}
