import { Request, Response, NextFunction } from 'express';
import { sendError } from '../utils/response';

interface Bucket {
  count: number;
  resetAt: number;
}

// In-memory and per-process: enough for a single server; use a shared store if the backend is ever scaled out.
export function rateLimit(options: { windowMs: number; max: number; message: string }) {
  const buckets = new Map<string, Bucket>();

  setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, options.windowMs).unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    bucket.count += 1;
    if (bucket.count > options.max) {
      res.setHeader('Retry-After', Math.ceil((bucket.resetAt - now) / 1000).toString());
      sendError(res, options.message, 429);
      return;
    }
    next();
  };
}
