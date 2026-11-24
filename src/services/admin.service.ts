import { Op } from 'sequelize';
import sequelize from '../config/database';
import { OrganizationSetting } from '../models/organization.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { PLATFORM_ORG_NAME } from '../bootstrap';
import { generatePasswordResetToken } from './auth.service';
import { sendPasswordResetEmail } from './email.service';
import { logAdminAction } from './audit.service';
import { getAccessBlock } from '../utils/account-status';
import { AdminAuditLog } from '../models/admin-audit-log.model';
import { EntitlementFeature, EntitlementStatus } from '../models/organization-entitlement.model';
import { getOrganizationEntitlements, hasOrganizationEntitlement, setOrganizationEntitlement } from './entitlement.service';
import { isTrackingGlobalEnabled } from './tracking-access.service';
import { WorkzenViewerLink, WorkzenViewerLinkStatus } from '../models/workzen-viewer-link.model';
import { WorkzenLiveSession, WorkzenLiveSessionStatus } from '../models/workzen-live-session.model';
import { deliverOrganizationLiveRevocations } from './workzen-live.service';

export type AccountStatus = 'ACTIVE' | 'INACTIVE';

export class AdminError extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
  }
}

export async function listOrganizations() {
  const organizations = await OrganizationSetting.findAll({
    where: { companyName: { [Op.ne]: PLATFORM_ORG_NAME } },
    attributes: [
      'id',
      'companyName',
      'businessAddress',
      'status',
      'deletionScheduledFor',
      'createdAt',
      [
        sequelize.literal('(SELECT COUNT(*) FROM "users" WHERE "users"."organizationId" = "OrganizationSetting"."id")'),
        'userCount',
      ],
    ],
    order: [['createdAt', 'DESC']],
  });

  return organizations.map((org) => {
    const row = org.toJSON() as Record<string, unknown>;
    return { ...row, userCount: Number(row.userCount) };
  });
}

export async function listUsers() {
  return User.findAll({
    attributes: [
      'id',
      'firstName',
      'lastName',
      'email',
      'status',
      'deletionScheduledFor',
      'roleId',
      'organizationId',
      'lastLogin',
      'createdAt',
    ],
    include: [
      { model: Role, attributes: ['name'], where: { name: { [Op.ne]: 'SuperAdmin' } } },
      { model: OrganizationSetting, attributes: ['companyName', 'status'] },
    ],
    order: [['createdAt', 'DESC']],
  });
}

/** Loads a manageable user; the Super Admin's own account is never returned. */
export async function findManagedUser(userId: number): Promise<User> {
  const user = await User.findByPk(userId, {
    include: [
      { model: Role, attributes: ['name'] },
      { model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] },
    ],
  });
  if (!user || user.role?.name === 'SuperAdmin') {
    throw new AdminError('User not found', 404);
  }
  return user;
}

/** Loads a manageable organization; the internal platform organization is never returned. */
export async function findManagedOrganization(organizationId: string): Promise<OrganizationSetting> {
  const organization = await OrganizationSetting.findByPk(organizationId);
  if (!organization || organization.companyName === PLATFORM_ORG_NAME) {
    throw new AdminError('Organization not found', 404);
  }
  return organization;
}

export async function setUserStatus(userId: number, status: AccountStatus, actorEmail: string) {
  const user = await findManagedUser(userId);
  // Clearing the refresh token ends the user's session on their next request.
  await user.update(status === 'INACTIVE' ? { status, refreshToken: null } : { status });
  await logAdminAction(
    actorEmail,
    status === 'ACTIVE' ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
    'USER',
    user.id,
    `${user.firstName} ${user.lastName} (${user.email})`,
  );
  return { id: user.id, status: user.status };
}

export async function setOrganizationStatus(organizationId: string, status: AccountStatus, actorEmail: string) {
  const organization = await findManagedOrganization(organizationId);
  await organization.update({ status });
  if (status === 'INACTIVE') {
    await User.update({ refreshToken: null }, { where: { organizationId } });
  }
  await logAdminAction(
    actorEmail,
    status === 'ACTIVE' ? 'ORGANIZATION_ACTIVATED' : 'ORGANIZATION_DEACTIVATED',
    'ORGANIZATION',
    organization.id,
    organization.companyName,
  );
  return { id: organization.id, status: organization.status };
}

export async function sendPasswordReset(userId: number, actorEmail: string) {
  const user = await findManagedUser(userId);
  if (getAccessBlock(user)) {
    throw new AdminError('This account is deactivated or scheduled for deletion. Activate it before sending a reset link.', 409);
  }

  const token = await generatePasswordResetToken(user.id);
  try {
    await sendPasswordResetEmail(user.email, user.firstName, token, user.id);
  } catch (err) {
    console.error('Failed to send password reset email:', err);
    throw new AdminError('The reset email could not be sent. Check the email settings on the server.', 502);
  }
  await logAdminAction(actorEmail, 'PASSWORD_RESET_SENT', 'USER', user.id, `${user.firstName} ${user.lastName} (${user.email})`);
  return { email: user.email };
}

/** Read-only detail for the organization popup. No credentials, tokens or WorkZen identifiers. */
export async function getOrganizationDetail(organizationId: string) {
  const organization = await findManagedOrganization(organizationId);
  const [userCount, owner] = await Promise.all([
    User.count({ where: { organizationId: organization.id } }),
    User.findOne({
      where: { organizationId: organization.id },
      attributes: ['id', 'firstName', 'lastName', 'email', 'status'],
      include: [{ model: Role, attributes: ['name'], where: { name: 'Owner' }, required: true }],
      order: [['createdAt', 'ASC']],
    }),
  ]);

  // The license is read from the entitlement table only. If that table is unavailable, say so: never guess.
  let workzenLicense: { status: 'ENABLED' | 'DISABLED' | 'UNAVAILABLE' };
  try {
    const license = await getWorkzenLicense(organization.id);
    workzenLicense = { status: license.status };
  } catch (err) {
    console.error(`[admin] WorkZen license unavailable: ${err instanceof Error ? err.name : 'unknown error'}`);
    workzenLicense = { status: 'UNAVAILABLE' };
  }

  return {
    id: organization.id,
    companyName: organization.companyName,
    businessAddress: organization.businessAddress,
    status: organization.status,
    deletionScheduledFor: organization.deletionScheduledFor,
    createdAt: organization.createdAt,
    userCount,
    owner: owner
      ? { id: owner.id, firstName: owner.firstName, lastName: owner.lastName, email: owner.email, status: owner.status }
      : null,
    workzenLicense,
  };
}

/** The WorkZen entitlement. A missing row is reported as DISABLED (Core-only). */
export async function getWorkzenLicense(organizationId: string) {
  const organization = await findManagedOrganization(organizationId);
  const rows = await getOrganizationEntitlements(organization.id);
  const row = rows.find((entry) => entry.feature === EntitlementFeature.WORKZEN);
  return {
    feature: EntitlementFeature.WORKZEN,
    status: row?.status ?? EntitlementStatus.DISABLED,
    grantedAt: row?.grantedAt ?? null,
    revokedAt: row?.revokedAt ?? null,
  };
}

/**
 * The WorkZen licence plus the Tracking state for the Super Admin popup. UNTESTED.
 * `tracking.globalMode` tells the popup whether to show the per-organization Tracking control at all: when
 * WORKZEN_TRACKING_GLOBAL_ENABLED is on, every licensed Owner has Tracking and there is nothing to grant.
 */
export async function getEntitlementOverview(organizationId: string) {
  const organization = await findManagedOrganization(organizationId);
  const rows = await getOrganizationEntitlements(organization.id);
  const workzen = rows.find((entry) => entry.feature === EntitlementFeature.WORKZEN);
  const tracking = rows.find((entry) => entry.feature === EntitlementFeature.WORKZEN_TRACKING);
  const liveScreens = rows.find((entry) => entry.feature === EntitlementFeature.WORKZEN_LIVE_SCREENS);
  return {
    feature: EntitlementFeature.WORKZEN,
    status: workzen?.status ?? EntitlementStatus.DISABLED,
    grantedAt: workzen?.grantedAt ?? null,
    revokedAt: workzen?.revokedAt ?? null,
    tracking: {
      globalMode: isTrackingGlobalEnabled(),
      status: tracking?.status ?? EntitlementStatus.DISABLED,
      grantedAt: tracking?.grantedAt ?? null,
      revokedAt: tracking?.revokedAt ?? null,
    },
    liveScreens: {
      status: liveScreens?.status ?? EntitlementStatus.DISABLED,
      grantedAt: liveScreens?.grantedAt ?? null,
      revokedAt: liveScreens?.revokedAt ?? null,
    },
  };
}

/** Changes only live-screen access and atomically queues withdrawals on revoke. */
export async function setLiveScreensAccess(organizationId: string, enabled: boolean, actorEmail: string, actorId: number) {
  const organization = await findManagedOrganization(organizationId);
  const result = await sequelize.transaction(async (transaction) => {
    const change = await setOrganizationEntitlement(
      organization.id, EntitlementFeature.WORKZEN_LIVE_SCREENS,
      enabled ? EntitlementStatus.ENABLED : EntitlementStatus.DISABLED, actorId, null, transaction,
    );
    if (!enabled) {
      const now = new Date();
      await WorkzenViewerLink.update(
        { status: WorkzenViewerLinkStatus.EXPIRED, encryptedVerifier: null, revokedAt: now, revokeReason: 'LIVE_SCREENS_ACCESS_REVOKED' },
        { where: { organizationId: organization.id, status: WorkzenViewerLinkStatus.PENDING }, transaction },
      );
      const links = await WorkzenViewerLink.findAll({
        where: { organizationId: organization.id, status: WorkzenViewerLinkStatus.ACTIVE },
        attributes: ['id'], transaction,
      });
      const ids = links.map((link) => link.id);
      if (ids.length) {
        await WorkzenViewerLink.update(
          { status: WorkzenViewerLinkStatus.REVOKING, revokeReason: 'LIVE_SCREENS_ACCESS_REVOKED', revokedAt: now, revokeAttempts: 0, nextRevokeAt: now },
          { where: { id: { [Op.in]: ids }, status: WorkzenViewerLinkStatus.ACTIVE }, transaction },
        );
        await WorkzenLiveSession.update(
          { status: WorkzenLiveSessionStatus.STOPPING, endReason: 'LIVE_SCREENS_ACCESS_REVOKED', nextStopAt: now },
          { where: { organizationId: organization.id, viewerLinkId: { [Op.in]: ids }, status: WorkzenLiveSessionStatus.ACTIVE }, transaction },
        );
      }
    }
    if (change.changed) {
      const suffix = ` | LIVE SCREENS | ${change.previousStatus ?? 'NONE'} -> ${change.row.status}`;
      await AdminAuditLog.create({ actorEmail, action: enabled ? 'LIVE_SCREENS_ACCESS_GRANTED' : 'LIVE_SCREENS_ACCESS_REVOKED', targetType: 'ORGANIZATION', targetId: organization.id, targetName: `${organization.companyName.slice(0, 255 - suffix.length)}${suffix}` }, { transaction });
    }
    return { organizationId: organization.id, feature: EntitlementFeature.WORKZEN_LIVE_SCREENS, status: change.row.status, changed: change.changed };
  });
  if (!enabled) {
    // Delivery can be slow or unavailable. The durable queue and the WorkZen lease handle retries after commit.
    void deliverOrganizationLiveRevocations(organization.id).catch(() => console.warn('[WorkZen live] withdrawal delivery deferred'));
  }
  return result;
}

/**
 * Grants or revokes Tracking for one organization (per-organization testing mode only). UNTESTED.
 *
 * - Refused with 409 while WORKZEN_TRACKING_GLOBAL_ENABLED is on: there is nothing to grant, and a hidden row
 *   would silently take effect if the mode changed later.
 * - A grant also needs an ENABLED WorkZen licence (409 otherwise). A revoke is always allowed.
 * - The entitlement change and its audit row share one transaction, like setWorkzenAccess.
 */
export async function setTrackingAccess(
  organizationId: string,
  enabled: boolean,
  actorEmail: string,
  actorId: number,
) {
  const organization = await findManagedOrganization(organizationId);

  if (isTrackingGlobalEnabled()) {
    throw new AdminError(
      'Tracking is enabled for every WorkZen-licensed organization, so it cannot be set per organization.',
      409,
    );
  }
  if (enabled && !(await hasOrganizationEntitlement(organization.id, EntitlementFeature.WORKZEN))) {
    throw new AdminError('Enable WorkZen + Attendance for this organization before granting Tracking.', 409);
  }

  return sequelize.transaction(async (transaction) => {
    const change = await setOrganizationEntitlement(
      organization.id,
      EntitlementFeature.WORKZEN_TRACKING,
      enabled ? EntitlementStatus.ENABLED : EntitlementStatus.DISABLED,
      actorId,
      null,
      transaction,
    );

    if (change.changed) {
      const previous = change.previousStatus ?? 'NONE';
      const suffix = ` | TRACKING | ${previous} -> ${change.row.status}`;
      await AdminAuditLog.create(
        {
          actorEmail,
          action: enabled ? 'TRACKING_ACCESS_GRANTED' : 'TRACKING_ACCESS_REVOKED',
          targetType: 'ORGANIZATION',
          targetId: organization.id,
          targetName: `${organization.companyName.slice(0, 255 - suffix.length)}${suffix}`,
        },
        { transaction },
      );
    }

    return {
      organizationId: organization.id,
      feature: EntitlementFeature.WORKZEN_TRACKING,
      status: change.row.status,
      changed: change.changed,
    };
  });
}

/**
 * Turns WorkZen access on or off for one organization.
 *
 * The entitlement change and its audit row are written in ONE transaction. If the audit insert fails,
 * the change is rolled back, so no license change can happen without an audit record.
 * The audit row has no details column, so the previous and new states are written into targetName.
 * It is not a generic audit extension, and the existing logAdminAction is deliberately not used
 * because it swallows its own errors.
 */
export async function setWorkzenAccess(
  organizationId: string,
  enabled: boolean,
  actorEmail: string,
  actorId: number,
) {
  const organization = await findManagedOrganization(organizationId);

  return sequelize.transaction(async (transaction) => {
    const change = await setOrganizationEntitlement(
      organization.id,
      EntitlementFeature.WORKZEN,
      enabled ? EntitlementStatus.ENABLED : EntitlementStatus.DISABLED,
      actorId,
      null,
      transaction,
    );

    if (change.changed) {
      const previous = change.previousStatus ?? 'NONE';
      const suffix = ` | WORKZEN | ${previous} -> ${change.row.status}`;
      await AdminAuditLog.create(
        {
          actorEmail,
          action: enabled ? 'WORKZEN_ACCESS_GRANTED' : 'WORKZEN_ACCESS_REVOKED',
          targetType: 'ORGANIZATION',
          targetId: organization.id,
          targetName: `${organization.companyName.slice(0, 255 - suffix.length)}${suffix}`,
        },
        { transaction },
      );
    }

    return {
      organizationId: organization.id,
      feature: EntitlementFeature.WORKZEN,
      status: change.row.status,
      changed: change.changed,
    };
  });
}
