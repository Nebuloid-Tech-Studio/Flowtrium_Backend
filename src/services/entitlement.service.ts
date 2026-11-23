import { QueryTypes, Transaction } from 'sequelize';
import sequelize from '../config/database';
import {
  EntitlementFeature,
  EntitlementStatus,
  OrganizationEntitlement,
} from '../models/organization-entitlement.model';

/**
 * Organization feature rights. UNTESTED. Only the Super Admin organization routes use it (Step 3).
 *
 * Dependency: these functions work only after (1) migrations/add-organization-entitlements.sql has been
 * applied and (2) OrganizationEntitlement is added to the `models` array in config/database.ts.
 * Until then they throw, and the routes answer 503. No fallback grants anything.
 *
 * Rules:
 * - Every query is scoped by organizationId. Callers take the id from the verified session or from an
 *   explicit Super Admin route. Never from a request body for tenant routes.
 * - Nothing here reads or writes WorkZen connection status, tokens, mappings or attendance rows.
 * - Nothing is placed in a JWT.
 */

export class EntitlementError extends Error {
  constructor(message: string, public statusCode: number = 400) {
    super(message);
    this.name = 'EntitlementError';
  }
}

/** The result of a change. `previousStatus` is null when no row existed, which means Core-only. */
export interface EntitlementChange {
  row: OrganizationEntitlement;
  previousStatus: EntitlementStatus | null;
  /** True only when the effective access changed. A missing row counts as DISABLED. */
  changed: boolean;
}

const KNOWN_FEATURES = new Set<string>(Object.values(EntitlementFeature));

export function isKnownEntitlementFeature(feature: string): boolean {
  return KNOWN_FEATURES.has(feature);
}

function assertKnownFeature(feature: string): void {
  if (!isKnownEntitlementFeature(feature)) throw new EntitlementError(`Unknown feature: ${feature}`);
}

/** The organization's entitlement rows, as plain values. */
export async function getOrganizationEntitlements(organizationId: string) {
  const rows = await OrganizationEntitlement.findAll({
    where: { organizationId },
    order: [['feature', 'ASC']],
  });
  return rows.map((row) => ({
    feature: row.feature,
    status: row.status,
    grantedAt: row.grantedAt,
    revokedAt: row.revokedAt,
  }));
}

/** True only when the row exists and is ENABLED. A missing row means the organization is Core-only. */
export async function hasOrganizationEntitlement(organizationId: string, feature: string): Promise<boolean> {
  assertKnownFeature(feature);
  const row = await OrganizationEntitlement.findOne({
    where: { organizationId, feature },
    attributes: ['status'],
  });
  return row?.status === EntitlementStatus.ENABLED;
}

/**
 * Moves one organization's feature to `target`.
 *
 * Runs in `externalTransaction` when given, so a caller can write its audit row in the same commit.
 * Otherwise it opens its own transaction.
 *
 * 1. Read the row with FOR UPDATE. This records the previous state.
 * 2. If there is no row, INSERT ... ON CONFLICT DO NOTHING ... RETURNING. ON CONFLICT is used instead of
 *    catching a UniqueConstraintError, because a caught error would abort the PostgreSQL transaction.
 *    An empty result means a concurrent request created the row first, so the row is re-read.
 * 3. If the row is already in `target`, nothing changes except `notes`.
 * 4. Otherwise the row is updated with the metadata rules below.
 *
 * Metadata: a grant sets grantedBy/grantedAt and clears revokedBy/revokedAt.
 * A revoke sets revokedBy/revokedAt and keeps the earlier grant fields.
 */
export async function setOrganizationEntitlement(
  organizationId: string,
  feature: string,
  target: EntitlementStatus,
  actorId: number | null,
  notes?: string | null,
  externalTransaction?: Transaction,
): Promise<EntitlementChange> {
  assertKnownFeature(feature);
  const now = new Date();
  const enabling = target === EntitlementStatus.ENABLED;

  const work = async (transaction: Transaction): Promise<EntitlementChange> => {
    const lockedRow = () =>
      OrganizationEntitlement.findOne({
        where: { organizationId, feature },
        lock: transaction.LOCK.UPDATE,
        transaction,
      });

    let row = await lockedRow();
    let previousStatus: EntitlementStatus | null = row?.status ?? null;

    if (!row) {
      const inserted = await sequelize.query<{ id: string }>(
        `INSERT INTO "organization_entitlements"
           ("id", "organizationId", "feature", "status", "grantedBy", "grantedAt", "revokedBy", "revokedAt", "notes", "createdAt", "updatedAt")
         VALUES (gen_random_uuid(), :organizationId, :feature, :status, :grantedBy, :grantedAt, :revokedBy, :revokedAt, :notes, NOW(), NOW())
         ON CONFLICT ("organizationId", "feature") DO NOTHING
         RETURNING "id"`,
        {
          type: QueryTypes.SELECT,
          transaction,
          replacements: {
            organizationId,
            feature,
            status: target,
            grantedBy: enabling ? actorId : null,
            grantedAt: enabling ? now : null,
            revokedBy: enabling ? null : actorId,
            revokedAt: enabling ? null : now,
            notes: notes ?? null,
          },
        },
      );
      row = await lockedRow();
      if (inserted.length === 0) {
        // A concurrent request created the row between our read and our insert, so it is the previous state.
        previousStatus = row?.status ?? null;
      }
    }

    if (!row) throw new EntitlementError('The entitlement row could not be read after the write', 500);

    // A missing row is Core-only, which is the same as DISABLED.
    const effectiveBefore = previousStatus ?? EntitlementStatus.DISABLED;
    const changed = effectiveBefore !== target;

    if (row.status === target) {
      if (notes !== undefined && notes !== row.notes) await row.update({ notes }, { transaction });
      return { row, previousStatus, changed };
    }

    const updated = enabling
      ? await row.update(
          {
            status: target,
            grantedBy: actorId,
            grantedAt: now,
            revokedBy: null,
            revokedAt: null,
            ...(notes !== undefined ? { notes } : {}),
          },
          { transaction },
        )
      : await row.update(
          {
            status: target,
            revokedBy: actorId,
            revokedAt: now,
            ...(notes !== undefined ? { notes } : {}),
          },
          { transaction },
        );
    return { row: updated, previousStatus, changed };
  };

  return externalTransaction ? work(externalTransaction) : sequelize.transaction(work);
}

/** Idempotent: granting an already ENABLED feature changes nothing. Internal only. */
export async function grantOrganizationEntitlement(
  organizationId: string,
  feature: string,
  actorId: number | null,
  notes?: string | null,
): Promise<OrganizationEntitlement> {
  return (await setOrganizationEntitlement(organizationId, feature, EntitlementStatus.ENABLED, actorId, notes)).row;
}

/** Idempotent: revoking an already DISABLED feature changes nothing. Does not touch any WorkZen connection. */
export async function revokeOrganizationEntitlement(
  organizationId: string,
  feature: string,
  actorId: number | null,
  notes?: string | null,
): Promise<OrganizationEntitlement> {
  return (await setOrganizationEntitlement(organizationId, feature, EntitlementStatus.DISABLED, actorId, notes)).row;
}
