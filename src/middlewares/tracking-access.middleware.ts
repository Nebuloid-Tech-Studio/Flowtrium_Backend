import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { FEATURE_LOCKED } from './entitlement.middleware';
import { getTrackingAccess } from '../services/tracking-access.service';

/**
 * Guard for the Tracking-specific WorkZen routes. UNTESTED. Place it AFTER authenticate.
 *
 * Unlike requireWorkzenLicense, this one is NOT behind WORKZEN_LICENSE_ENFORCEMENT: Tracking is a new feature,
 * so the WORKZEN licence and the Tracking rule are always checked.
 *
 * - Only an Owner of an organization passes. Managers, employees and the Super Admin get 403.
 * - Everything is decided by getTrackingAccess; nothing from the request body or query is trusted.
 * - A database failure answers 503, never "allowed".
 */
export async function requireTrackingAccess(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Authentication required' });
    return;
  }

  let effective: boolean;
  try {
    effective = (await getTrackingAccess(req.user.orgId, req.user.role)).effective;
  } catch (err) {
    console.error(`[tracking] access check failed: ${err instanceof Error ? err.name : 'unknown error'}`);
    res.status(503).json({ success: false, message: 'Tracking access could not be verified. Please try again.' });
    return;
  }

  if (!effective) {
    res.status(403).json({
      success: false,
      code: FEATURE_LOCKED,
      message: 'Tracking is not available for your organization.',
    });
    return;
  }
  next();
}
