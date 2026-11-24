import { Response, NextFunction } from 'express';
import * as adminService from '../services/admin.service';
import { AdminError } from '../services/admin.service';
import { isKnownEntitlementFeature } from '../services/entitlement.service';
import { EntitlementFeature } from '../models/organization-entitlement.model';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';

// Mounted under /api/admin, which already requires authenticate + SUPER_ADMIN (admin.routes.ts).
// UNTESTED. Attaches to routes only when the migration and model registration are approved (see GUIDE).

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseOrganizationId(value: string): string | null {
  return UUID_PATTERN.test(value) ? value : null;
}

/** Admin errors keep their message. Anything else is a storage problem: say so, log only the error name. */
function respondWithError(err: unknown, res: Response, storageMessage: string): void {
  if (err instanceof AdminError) {
    sendError(res, err.message, err.statusCode);
    return;
  }
  console.error(`[admin] entitlement storage error: ${err instanceof Error ? err.name : 'unknown error'}`);
  sendError(res, storageMessage, 503);
}

export async function getOrganization(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const organizationId = parseOrganizationId(req.params.id as string);
  if (!organizationId) {
    sendError(res, 'Invalid organization id', 400);
    return;
  }
  try {
    sendSuccess(res, await adminService.getOrganizationDetail(organizationId), 'Organization retrieved');
  } catch (err) {
    if (err instanceof AdminError) {
      sendError(res, err.message, err.statusCode);
      return;
    }
    next(err);
  }
}

export async function getEntitlements(req: AuthRequest, res: Response): Promise<void> {
  const organizationId = parseOrganizationId(req.params.id as string);
  if (!organizationId) {
    sendError(res, 'Invalid organization id', 400);
    return;
  }
  try {
    sendSuccess(res, await adminService.getEntitlementOverview(organizationId), 'Entitlements retrieved');
  } catch (err) {
    respondWithError(err, res, 'License settings are not available on this server yet.');
  }
}

export async function updateEntitlement(req: AuthRequest, res: Response): Promise<void> {
  const organizationId = parseOrganizationId(req.params.id as string);
  if (!organizationId) {
    sendError(res, 'Invalid organization id', 400);
    return;
  }

  const feature = req.params.feature as string;
  if (
    !isKnownEntitlementFeature(feature) ||
    (feature !== EntitlementFeature.WORKZEN && feature !== EntitlementFeature.WORKZEN_TRACKING && feature !== EntitlementFeature.WORKZEN_LIVE_SCREENS)
  ) {
    sendError(res, 'Unsupported feature', 400);
    return;
  }

  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') {
    sendError(res, '"enabled" must be true or false', 400);
    return;
  }

  // The actor comes only from the verified token. Nothing from the request body identifies the actor.
  try {
    if (feature === EntitlementFeature.WORKZEN_LIVE_SCREENS) {
      const live = await adminService.setLiveScreensAccess(organizationId, enabled, req.user!.email, req.user!.userId);
      sendSuccess(res, live, enabled ? 'Live Screens enabled' : 'Live Screens disabled');
      return;
    }
    if (feature === EntitlementFeature.WORKZEN_TRACKING) {
      const tracking = await adminService.setTrackingAccess(organizationId, enabled, req.user!.email, req.user!.userId);
      sendSuccess(res, tracking, enabled ? 'Tracking access granted' : 'Tracking access revoked');
      return;
    }
    const result = await adminService.setWorkzenAccess(organizationId, enabled, req.user!.email, req.user!.userId);
    sendSuccess(
      res,
      result,
      enabled ? 'WorkZen access enabled' : 'WorkZen access disabled',
    );
  } catch (err) {
    respondWithError(err, res, 'The WorkZen access change was not saved. Nothing was changed. Try again.');
  }
}
