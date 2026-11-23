import { UniqueConstraintError } from 'sequelize';
import { PLATFORM_ORG_NAME } from '../bootstrap';
import { OrganizationSetting } from '../models/organization.model';
import { EntitlementFeature } from '../models/organization-entitlement.model';
import { OrganizationUpgradeRequest, UpgradeRequestStatus } from '../models/organization-upgrade-request.model';
import { Role } from '../types';
import { hasOrganizationEntitlement } from './entitlement.service';

/**
 * Tenant side of WorkZen upgrade requests. UNTESTED and INACTIVE: no route mounts it yet.
 * Dependencies: the migration add-organization-upgrade-requests.sql and the model registration in config/database.ts.
 *
 * Rules:
 * - The organization and the requester come only from the verified session. No body field is trusted for either.
 * - Only Owners submit. The route checks that; the service does not rely on it alone for the active check.
 * - A duplicate PENDING request is refused twice: by a friendly check, and by the partial unique index,
 *   which catches two simultaneous submissions.
 */

export class UpgradeRequestError extends Error {
  constructor(message: string, public statusCode: number = 400) {
    super(message);
    this.name = 'UpgradeRequestError';
  }
}

export const WORKZEN_FEATURE = EntitlementFeature.WORKZEN;

export type TenantRequestStatus = 'NONE' | UpgradeRequestStatus;

export interface WorkzenRequestView {
  feature: string;
  /** NONE when the organization has never asked. Otherwise the status of its most recent request. */
  requestStatus: TenantRequestStatus;
  requestedAt: Date | null;
  reviewedAt: Date | null;
  /** The Super Admin's note. Shown only for a REJECTED request. */
  reviewNote: string | null;
  /** Whether WORKZEN is currently enabled. Read from the entitlement, never from a request. */
  enabled: boolean;
}

async function assertActiveOrganization(organizationId: string): Promise<void> {
  const organization = await OrganizationSetting.findByPk(organizationId, {
    attributes: ['id', 'companyName', 'status', 'deletionScheduledFor'],
  });
  if (!organization || organization.companyName === PLATFORM_ORG_NAME) {
    throw new UpgradeRequestError('Organization not found', 404);
  }
  if (organization.status !== 'ACTIVE' || organization.deletionScheduledFor) {
    throw new UpgradeRequestError('Your organization is not active, so requests cannot be submitted.', 403);
  }
}

/** The state the tenant sees. Safe to return: no reviewer identity, no requester identity, no internal ids. */
export async function getWorkzenRequestState(organizationId: string): Promise<WorkzenRequestView> {
  const [enabled, latest] = await Promise.all([
    hasOrganizationEntitlement(organizationId, WORKZEN_FEATURE),
    OrganizationUpgradeRequest.findOne({
      where: { organizationId, feature: WORKZEN_FEATURE },
      order: [['createdAt', 'DESC']],
    }),
  ]);

  return {
    feature: WORKZEN_FEATURE,
    requestStatus: latest?.status ?? 'NONE',
    requestedAt: latest?.createdAt ?? null,
    reviewedAt: latest?.reviewedAt ?? null,
    reviewNote: latest?.status === UpgradeRequestStatus.REJECTED ? latest.reviewNote : null,
    enabled,
  };
}

/** Submits a WORKZEN request for the caller's organization. Callers must already have checked the role. */
export async function submitWorkzenRequest(
  organizationId: string,
  requestedBy: number,
  requesterRole: string,
  message: string | null,
): Promise<WorkzenRequestView> {
  // Enforced here as well as on the route: a request is an Owner action no matter which caller reaches the service.
  if (requesterRole !== Role.OWNER) {
    throw new UpgradeRequestError('Only the organization Owner can request WorkZen access.', 403);
  }
  await assertActiveOrganization(organizationId);

  if (await hasOrganizationEntitlement(organizationId, WORKZEN_FEATURE)) {
    throw new UpgradeRequestError('WorkZen is already enabled for your organization.', 409);
  }

  const alreadyPending = await OrganizationUpgradeRequest.findOne({
    where: { organizationId, feature: WORKZEN_FEATURE, status: UpgradeRequestStatus.PENDING },
    attributes: ['id'],
  });
  if (alreadyPending) {
    throw new UpgradeRequestError('A WorkZen request is already waiting for review.', 409);
  }

  try {
    await OrganizationUpgradeRequest.create({
      organizationId,
      requestedBy,
      feature: WORKZEN_FEATURE,
      status: UpgradeRequestStatus.PENDING,
      requestMessage: message && message.trim() ? message.trim() : null,
    });
  } catch (err) {
    // Two submissions raced past the check above. The partial unique index refused the second.
    if (err instanceof UniqueConstraintError) {
      throw new UpgradeRequestError('A WorkZen request is already waiting for review.', 409);
    }
    throw err;
  }

  return getWorkzenRequestState(organizationId);
}
