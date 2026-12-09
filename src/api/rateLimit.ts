import type { NextFunction, Request, RequestHandler, Response } from 'express';

export interface RateLimitOptions {
  /** Requests allowed per key per window. 0 turns the limit off. */
  maxPerWindow: number;
  windowMs?: number;
  /** Called when a request is rejected (used to write the audit row). */
  onLimited?: (req: Request) => void | Promise<void>;
  /** Clock for tests. */
  now?: () => number;
}

interface Window {
  startedAt: number;
  count: number;
}

/**
 * A small in-memory limiter: at most `maxPerWindow` requests per API key per minute.
 * It runs after authentication, so it counts per key, never per anonymous caller.
 * This protects the (slow, expensive) model from a runaway client. It is per process,
 * which is enough for a single-container deployment.
 */
export function rateLimitByKey(options: RateLimitOptions): RequestHandler {
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? Date.now;
  const windows = new Map<number, Window>();

  return async (req: Request, res: Response, next: NextFunction) => {
    const keyId = req.caller?.keyId;
    if (options.maxPerWindow === 0 || keyId === undefined) {
      next();
      return;
    }

    const current = now();
    // Forget windows that have ended, so the map cannot grow without bound.
    for (const [id, window] of windows) {
      if (current - window.startedAt >= windowMs) windows.delete(id);
    }

    const window = windows.get(keyId) ?? { startedAt: current, count: 0 };
    window.count += 1;
    windows.set(keyId, window);

    if (window.count > options.maxPerWindow) {
      const retryAfter = Math.max(1, Math.ceil((window.startedAt + windowMs - current) / 1000));
      try {
        await options.onLimited?.(req);
      } catch (error) {
        next(error);
        return;
      }
      res.status(429).set('Retry-After', String(retryAfter)).json({ error: 'rate_limited' });
      return;
    }
    next();
  };
}
