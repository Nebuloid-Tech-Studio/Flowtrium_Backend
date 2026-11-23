import { EntitlementFeature } from '../models/organization-entitlement.model';
import { Role } from '../types';
import { hasOrganizationEntitlement } from './entitlement.service';

/**
 * Who may open the Owner Tracking screen. UNTESTED. This is the single source of truth: the frontend only asks
 * the server for the result and never recomputes it.
 *
 *   effective = role is OWNER
 *               AND the organization has an ENABLED WORKZEN licence            (always required)
 *               AND ( WORKZEN_TRACKING_GLOBAL_ENABLED is on
 *                     OR the organization has an ENABLED WORKZEN_TRACKING grant )
 *
 * Managers, employees and the Super Admin (who has no organization) are never effective.
 */

export const TRACKING_GLOBAL_ENV = 'WORKZEN_TRACKING_GLOBAL_ENABLED';

let warnedAboutInvalidValue = false;

/**
 * Reads WORKZEN_TRACKING_GLOBAL_ENABLED on every call, so it follows the process environment.
 *   unset or empty  -> true  (every licensed Owner has Tracking)
 *   "true"          -> true
 *   "false"         -> false (per-organization testing mode: a Super Admin grant is required)
 *   anything else   -> false, with one warning. A typo must never open access to everyone.
 */
export function isTrackingGlobalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[TRACKING_GLOBAL_ENV];
  if (raw === undefined || raw.trim() === '') return true;
  const value = raw.trim().toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (!warnedAboutInvalidValue) {
    warnedAboutInvalidValue = true;
    console.warn(
      `[tracking] ${TRACKING_GLOBAL_ENV} has an invalid value (expected "true" or "false"). ` +
        'Treating it as "false": Tracking needs a per-organization grant.',
    );
  }
  return false;
}

export interface TrackingAccess {
  /** The organization holds an ENABLED WORKZEN licence. */
  licensed: boolean;
  /** WORKZEN_TRACKING_GLOBAL_ENABLED is on. */
  globalMode: boolean;
  /** An ENABLED WORKZEN_TRACKING grant exists. Only looked up in per-organization mode. */
  granted: boolean;
  /** The answer that matters. */
  effective: boolean;
}

export async function getTrackingAccess(organizationId: string | undefined, role: string | undefined): Promise<TrackingAccess> {
  const globalMode = isTrackingGlobalEnabled();
  if (role !== Role.OWNER || !organizationId) {
    return { licensed: false, globalMode, granted: false, effective: false };
  }

  const licensed = await hasOrganizationEntitlement(organizationId, EntitlementFeature.WORKZEN);
  if (!licensed) return { licensed: false, globalMode, granted: false, effective: false };

  const granted = globalMode ? false : await hasOrganizationEntitlement(organizationId, EntitlementFeature.WORKZEN_TRACKING);
  return { licensed, globalMode, granted, effective: globalMode || granted };
}
