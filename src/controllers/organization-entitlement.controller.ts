import { Response } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import { hasOrganizationEntitlement } from '../services/entitlement.service';
import { getTrackingAccess } from '../services/tracking-access.service';
import { EntitlementFeature, EntitlementStatus } from '../models/organization-entitlement.model';

// UNTESTED and INACTIVE (Step 10). Mounted by nothing. Read-only, for the caller's own organization.

/**
 * Returns the organization's WORKZEN entitlement as ENABLED or DISABLED. A missing row is DISABLED, which is the
 * Core-only default. A storage failure returns 503 and never a status, so an outage cannot read as "unlicensed".
 * Nothing about OAuth connections is returned.
 */
export async function getWorkzenEntitlement(req: AuthRequest, res: Response): Promise<void> {
  // The organization comes only from the verified token. A Super Admin has none, so they get no answer here.
  if (!req.user?.orgId) {
    sendError(res, 'Insufficient permissions', 403);
    return;
  }
  try {
    const enabled = await hasOrganizationEntitlement(req.user.orgId, EntitlementFeature.WORKZEN);
    sendSuccess(
      res,
      {
        feature: EntitlementFeature.WORKZEN,
        status: enabled ? EntitlementStatus.ENABLED : EntitlementStatus.DISABLED,
      },
      'Entitlement retrieved',
    );
  } catch (err) {
    console.error(`[entitlements] tenant read failed: ${err instanceof Error ? err.name : 'unknown error'}`);
    sendError(res, 'License settings are not available on this server yet.', 503);
  }
}

/**
 * Whether the caller may use the Tracking screen. UNTESTED. Returns only `effective`, calculated on the server
 * (see services/tracking-access.service.ts): never the mode, never the grant. A Manager or employee gets
 * `effective: false`, not an error, so the sidebar can simply stay hidden.
 */
export async function getTrackingAccessState(req: AuthRequest, res: Response): Promise<void> {
  if (!req.user?.orgId) {
    sendError(res, 'Insufficient permissions', 403);
    return;
  }
  try {
    const access = await getTrackingAccess(req.user.orgId, req.user.role);
    sendSuccess(res, { feature: 'TRACKING', effective: access.effective }, 'Tracking access retrieved');
  } catch (err) {
    console.error(`[tracking] tenant read failed: ${err instanceof Error ? err.name : 'unknown error'}`);
    sendError(res, 'Tracking access is not available on this server yet.', 503);
  }
}
