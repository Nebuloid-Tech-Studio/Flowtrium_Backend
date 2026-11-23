import { Response, NextFunction } from 'express';
import { AuthRequest, Role } from '../types';
import { hasOrganizationEntitlement, isKnownEntitlementFeature } from '../services/entitlement.service';
import { EntitlementFeature } from '../models/organization-entitlement.model';

/** Stable error code for clients. Returned in the body of a 403 when the organization lacks the feature. */
export const FEATURE_LOCKED = 'FEATURE_LOCKED';

/**
 * Requires that the caller's organization holds an ENABLED entitlement for `feature`.
 *
 * UNTESTED. Used only through requireWorkzenLicense below, which is a no-op unless WORKZEN_LICENSE_ENFORCEMENT=true.
 *
 * - Runs after `authenticate`, which must have set req.user. It does not replace authentication or
 *   role/permission checks; keep those middlewares on the route as well.
 * - The organization comes only from req.user.orgId (the verified token, re-checked by authenticate).
 *   organizationId in a body, query or URL is never used.
 * - Super Admin has no organization, so it is refused here, as requirePermission already does.
 * - Database failures return a generic 503 and log only the error name, never the query or the data.
 */
export function requireOrganizationEntitlement(feature: string) {
  if (!isKnownEntitlementFeature(feature)) {
    // A typo in a route file should fail at startup, not at request time.
    throw new Error(`requireOrganizationEntitlement: unknown feature "${feature}"`);
  }

  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }
    if (req.user.role === Role.SUPER_ADMIN || !req.user.orgId) {
      res.status(403).json({ success: false, message: 'Insufficient permissions' });
      return;
    }

    let allowed: boolean;
    try {
      allowed = await hasOrganizationEntitlement(req.user.orgId, feature);
    } catch (err) {
      console.error(`[entitlement] check failed for ${feature}: ${err instanceof Error ? err.name : 'unknown error'}`);
      res.status(503).json({ success: false, message: 'Feature access could not be verified. Please try again.' });
      return;
    }

    if (!allowed) {
      res.status(403).json({
        success: false,
        code: FEATURE_LOCKED,
        message: 'This feature is not included in your organization.',
      });
      return;
    }
    next();
  };
}

/** The environment switch. Licence enforcement for WorkZen routes is OFF unless it is exactly "true". */
export const WORKZEN_LICENSE_ENFORCEMENT_ENV = 'WORKZEN_LICENSE_ENFORCEMENT';

const checkWorkzenEntitlement = requireOrganizationEntitlement(EntitlementFeature.WORKZEN);

/**
 * Guard for the WorkZen data and connection routes. UNTESTED.
 *
 * - Switch OFF (default): does nothing, so every route behaves exactly as it did before licensing.
 * - Switch ON: the caller's organization must hold an ENABLED WORKZEN entitlement, otherwise 403 FEATURE_LOCKED.
 *   A database failure answers 503, never "allowed".
 *
 * Place it AFTER authenticate and any role or permission check, so those checks keep their own answers. The switch
 * is read on each request, so it follows the process environment (a change needs a backend restart to take effect).
 */
export function requireWorkzenLicense(req: AuthRequest, res: Response, next: NextFunction): void | Promise<void> {
  if (process.env[WORKZEN_LICENSE_ENFORCEMENT_ENV] !== 'true') {
    next();
    return;
  }
  return checkWorkzenEntitlement(req, res, next);
}
