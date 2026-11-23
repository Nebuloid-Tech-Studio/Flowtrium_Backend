import { Op } from 'sequelize';
import sequelize from '../config/database';
import { PLATFORM_ORG_NAME } from '../bootstrap';
import { AdminAuditLog } from '../models/admin-audit-log.model';
import { OrganizationSetting } from '../models/organization.model';
import { User } from '../models/user.model';
import { EntitlementFeature, EntitlementStatus } from '../models/organization-entitlement.model';
import { OrganizationUpgradeRequest, UpgradeRequestStatus } from '../models/organization-upgrade-request.model';
import { setOrganizationEntitlement } from './entitlement.service';
import { UpgradeRequestError, WORKZEN_FEATURE } from './upgrade-request.service';

/**
 * Super Admin side of WorkZen upgrade requests. UNTESTED and INACTIVE: no route mounts it yet.
 *
 * Every review runs in one transaction that locks the request row first, then the entitlement row
 * (the same order everywhere, so two reviews cannot deadlock). The audit rows are written in that transaction,
 * so a failed audit write rolls back the review and the entitlement change together.
 */

interface Reviewer {
  id: number;
  email: string;
}

const ACTION_APPROVED = 'UPGRADE_REQUEST_APPROVED';
const ACTION_REJECTED = 'UPGRADE_REQUEST_REJECTED';

function fitName(name: string, suffix: string): string {
  return `${name.slice(0, 255 - suffix.length)}${suffix}`;
}

function personName(user: { firstName: string; lastName: string } | undefined | null): string | null {
  if (!user) return null;
  return `${user.firstName} ${user.lastName}`.trim() || null;
}

/** Loads organizations and users for a page of requests in two queries, not one per row. */
async function summarize(rows: OrganizationUpgradeRequest[], detail: boolean) {
  const organizationIds = [...new Set(rows.map((row) => row.organizationId))];
  const userIds = [...new Set(rows.flatMap((row) => [row.requestedBy, row.reviewedBy]).filter((id): id is number => id != null))];

  const [organizations, users] = await Promise.all([
    OrganizationSetting.findAll({ where: { id: { [Op.in]: organizationIds } }, attributes: ['id', 'companyName'] }),
    User.findAll({
      where: { id: { [Op.in]: userIds } },
      attributes: ['id', 'firstName', 'lastName', 'email'],
    }),
  ]);
  const orgById = new Map(organizations.map((org) => [org.id, org]));
  const userById = new Map(users.map((user) => [user.id, user]));

  return rows.map((row) => {
    const requester = userById.get(row.requestedBy);
    const reviewer = row.reviewedBy != null ? userById.get(row.reviewedBy) : undefined;
    const base = {
      id: row.id,
      organizationId: row.organizationId,
      organizationName: orgById.get(row.organizationId)?.companyName ?? null,
      feature: row.feature,
      status: row.status,
      requestedBy: { id: row.requestedBy, name: personName(requester), email: requester?.email ?? null },
      createdAt: row.createdAt,
      reviewedAt: row.reviewedAt,
    };
    if (!detail) return base;
    return {
      ...base,
      requestMessage: row.requestMessage,
      reviewNote: row.reviewNote,
      reviewedBy: row.reviewedBy != null ? { id: row.reviewedBy, name: personName(reviewer), email: reviewer?.email ?? null } : null,
    };
  });
}

export async function listUpgradeRequests(filter: { status?: string; organizationId?: string }) {
  const where: { status?: string; organizationId?: string } = {};
  if (filter.status) where.status = filter.status;
  if (filter.organizationId) where.organizationId = filter.organizationId;

  const rows = await OrganizationUpgradeRequest.findAll({
    where,
    order: [['createdAt', 'DESC']],
    limit: 500,
  });
  return summarize(rows, false);
}

export async function getUpgradeRequest(requestId: string) {
  const row = await OrganizationUpgradeRequest.findByPk(requestId);
  if (!row) throw new UpgradeRequestError('Request not found', 404);
  const [summary] = await summarize([row], true);
  return summary;
}

export async function approveUpgradeRequest(requestId: string, reviewer: Reviewer, note: string | null) {
  return sequelize.transaction(async (transaction) => {
    const request = await OrganizationUpgradeRequest.findByPk(requestId, {
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (!request) throw new UpgradeRequestError('Request not found', 404);
    if (request.status !== UpgradeRequestStatus.PENDING) {
      throw new UpgradeRequestError(`This request has already been ${request.status.toLowerCase()}.`, 409);
    }

    const organization = await OrganizationSetting.findByPk(request.organizationId, {
      attributes: ['id', 'companyName'],
      transaction,
    });
    if (!organization || organization.companyName === PLATFORM_ORG_NAME) {
      throw new UpgradeRequestError('Organization not found', 404);
    }

    // Grants WORKZEN to the request's own organization. The organization comes from the stored request, never from the reviewer.
    const change = await setOrganizationEntitlement(
      organization.id,
      WORKZEN_FEATURE,
      EntitlementStatus.ENABLED,
      reviewer.id,
      undefined,
      transaction,
    );

    const reviewedAt = new Date();
    await request.update(
      { status: UpgradeRequestStatus.APPROVED, reviewedBy: reviewer.id, reviewedAt, reviewNote: note },
      { transaction },
    );

    if (change.changed) {
      const previous = change.previousStatus ?? 'NONE';
      const suffix = ` | WORKZEN | ${previous} -> ${change.row.status}`;
      await AdminAuditLog.create(
        {
          actorEmail: reviewer.email,
          action: 'WORKZEN_ACCESS_GRANTED',
          targetType: 'ORGANIZATION',
          targetId: organization.id,
          targetName: fitName(organization.companyName, suffix),
        },
        { transaction },
      );
    }
    await AdminAuditLog.create(
      {
        actorEmail: reviewer.email,
        action: ACTION_APPROVED,
        targetType: 'ORGANIZATION',
        targetId: organization.id,
        targetName: fitName(organization.companyName, ` | request ${request.id}`),
      },
      { transaction },
    );

    const [summary] = await summarize([request], true);
    return summary;
  });
}

/** A rejection note is required, so the Super Admin always records why. The entitlement is not touched. */
export async function rejectUpgradeRequest(requestId: string, reviewer: Reviewer, note: string) {
  // Checked again here, not only by the validator, so no caller can reject without a reason.
  if (!note.trim()) throw new UpgradeRequestError('A rejection note is required', 400);
  return sequelize.transaction(async (transaction) => {
    const request = await OrganizationUpgradeRequest.findByPk(requestId, {
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (!request) throw new UpgradeRequestError('Request not found', 404);
    if (request.status !== UpgradeRequestStatus.PENDING) {
      throw new UpgradeRequestError(`This request has already been ${request.status.toLowerCase()}.`, 409);
    }

    const organization = await OrganizationSetting.findByPk(request.organizationId, {
      attributes: ['id', 'companyName'],
      transaction,
    });
    if (!organization || organization.companyName === PLATFORM_ORG_NAME) {
      throw new UpgradeRequestError('Organization not found', 404);
    }

    await request.update(
      { status: UpgradeRequestStatus.REJECTED, reviewedBy: reviewer.id, reviewedAt: new Date(), reviewNote: note },
      { transaction },
    );
    await AdminAuditLog.create(
      {
        actorEmail: reviewer.email,
        action: ACTION_REJECTED,
        targetType: 'ORGANIZATION',
        targetId: organization.id,
        targetName: fitName(organization.companyName, ` | WORKZEN | request ${request.id}`),
      },
      { transaction },
    );

    const [summary] = await summarize([request], true);
    return summary;
  });
}
