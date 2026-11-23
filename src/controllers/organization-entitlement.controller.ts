import { Response } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import { hasOrganizationEntitlement } from '../services/entitlement.service';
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
