import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { isLiveScreensEnabled } from '../config/workzen-live.config';

/**
 * Switch for the live-screen routes. UNTESTED against production. With WORKZEN_LIVE_SCREENS_ENABLED unset or not
 * "true" the routes answer 404, as if they did not exist, for every caller. Read on every request.
 *
 * Authentication and the Owner/Tracking checks still run first (see workzen-live.routes.ts), so a caller who is not
 * allowed to be here learns nothing from the difference.
 */
export function requireLiveScreensEnabled(_req: AuthRequest, res: Response, next: NextFunction): void {
  if (!isLiveScreensEnabled()) {
    res.status(404).json({ success: false, code: 'LIVE_SCREENS_DISABLED', message: 'Not found' });
    return;
  }
  next();
}
