/**
 * The retention report and cleanup for design files (rules in design-retention-rules).
 *
 * Files are judged, not versions: a stored file is removed only when every version that points to it qualifies and no
 * task attachment or project file points to it. A Google Drive file is removed only when Drive shows the tag Flowtrium
 * puts on the files it uploads; a file without it is left alone. Drive files are moved to the trash, which Google
 * empties after 30 days.
 *
 * The report only reads, inside a read-only transaction. Cleanup runs only when DESIGN_RETENTION_CLEANUP_ENABLED is
 * "true". A failed removal is recorded and tried again by a later run; nothing is shown as expired until its file is
 * really gone.
 */
import fs from 'fs/promises';
import path from 'path';
import { Op, QueryTypes, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { TaskAttachment } from '../models/task-attachment.model';
import { ProjectAttachment } from '../models/project-attachment.model';
import { DesignFileExpiration } from '../models/design-file-expiration.model';
import { LocalStorageProvider, driveIdOf, getOrganizationStorageProvider } from './storage.service';
import { GoogleDriveStorageProvider } from './google-drive-storage.provider';
import { isPrivateKey, privatePathOf, privateRoot } from './design-storage';
import {
  RetentionExclusion,
  RetentionReason,
  RetentionVerdict,
  classifyVersion,
  cleanupEnabled,
  retentionDaysFrom,
} from './design-retention-rules';

export const CLEANUP_DISABLED =
  'Retention cleanup is disabled. Set DESIGN_RETENTION_CLEANUP_ENABLED=true to allow it.';

export type StorageKind = 'PRIVATE' | 'LOCAL' | 'DRIVE';
export type FileExclusion =
  | RetentionExclusion
  | 'ALREADY_REMOVED'
  | 'NO_STORED_FILE'
  | 'SHARED_REFERENCE';

export interface EligibleFile {
  organizationId: string;
  /** The Drive file id, or the storage key on this server. */
  identity: string;
  kind: StorageKind;
  fileSize: number;
  versions: Array<{ id: string; reason: RetentionReason; since: Date }>;
}

/** What the rules allow to be removed, before anything is measured. */
export interface RetentionPlan {
  retentionDays: number;
  eligible: EligibleFile[];
  /** How many versions are kept, by the first reason that keeps them. */
  excluded: Partial<Record<FileExclusion, number>>;
}

export interface RetentionReport extends RetentionPlan {
  /** Eligible files found on this server, with their sizes as measured on disk. */
  confirmed: { files: number; bytes: number; privateBytes: number; localBytes: number };
  /**
   * Eligible by the rules but not checked with Google Drive: the report does not contact Drive. Some may carry no
   * Flowtrium tag and would be left alone, so this is an estimate (from sizes recorded at upload), not reclaimable space.
   */
  driveUnverified: { files: number; estimatedBytes: number };
  /** Eligible records whose file is not on this server. Nothing would be reclaimed for them. */
  missingOnServer: number;
}

export interface RetentionOptions {
  organizationId?: string;
  retentionDays?: number;
  now?: Date;
}

interface VersionRow {
  id: string;
  organizationId: string;
  deliverableId: string;
  versionNumber: number;
  approvalStatus: string | null;
  submittedAt: Date | null;
  decidedAt: Date | null;
  createdAt: Date;
  storageKey: string | null;
  driveFileId: string | null;
  fileSize: number | null;
  taskId: string;
  requiresApproval: boolean;
  statusName: string | null;
  isCompleted: boolean | null;
  taskUpdatedAt: Date | null;
}

const identityOf = (v: { driveFileId: string | null; storageKey: string | null }): string | null =>
  driveIdOf(v) || v.storageKey || null;

function kindOf(v: { driveFileId: string | null; storageKey: string | null }): StorageKind {
  if (driveIdOf(v)) return 'DRIVE';
  return isPrivateKey(v.storageKey) ? 'PRIVATE' : 'LOCAL';
}

async function loadVersions(organizationId: string | undefined, tx: Transaction): Promise<VersionRow[]> {
  return sequelize.query<VersionRow>(
    `SELECT v."id", v."organizationId", v."deliverableId", v."versionNumber", v."approvalStatus", v."submittedAt",
            v."decidedAt", v."createdAt", v."storageKey", v."driveFileId", v."fileSize",
            d."taskId", d."requiresApproval", s."name" AS "statusName", s."isCompleted", t."updatedAt" AS "taskUpdatedAt"
       FROM "task_deliverable_versions" v
       JOIN "task_deliverables" d ON d."id" = v."deliverableId"
       JOIN "tasks" t ON t."id" = d."taskId"
       LEFT JOIN "task_statuses" s ON s."id" = t."statusId"
      ${organizationId ? 'WHERE v."organizationId" = :organizationId' : ''}`,
    { replacements: { organizationId }, type: QueryTypes.SELECT, transaction: tx },
  );
}

/** Removal records by version id. The table may not exist yet when the report is run before the migration. */
async function removedVersionIds(tx: Transaction): Promise<Set<string>> {
  const table = await sequelize.query<{ name: string | null }>(
    `SELECT to_regclass('public.design_file_expirations')::text AS "name"`,
    { type: QueryTypes.SELECT, transaction: tx },
  );
  if (!table[0]?.name) return new Set();
  const rows = await DesignFileExpiration.findAll({
    where: { status: 'DELETED' },
    attributes: ['versionId'],
    transaction: tx,
  });
  return new Set(rows.map((row) => row.versionId));
}

/** Identities that a task attachment or a project file also points to, in any organization. */
async function usedElsewhere(identities: string[], tx: Transaction): Promise<Set<string>> {
  const used = new Set<string>();
  if (identities.length === 0) return used;
  const where = { [Op.or]: [{ storageKey: { [Op.in]: identities } }, { driveFileId: { [Op.in]: identities } }] };
  const rows = [
    ...(await TaskAttachment.findAll({ where, attributes: ['storageKey', 'driveFileId'], transaction: tx })),
    ...(await ProjectAttachment.findAll({ where, attributes: ['storageKey', 'driveFileId'], transaction: tx })),
  ];
  for (const row of rows) {
    if (row.storageKey) used.add(row.storageKey);
    if (row.driveFileId) used.add(row.driveFileId);
  }
  return used;
}

async function evaluate(options: RetentionOptions, tx: Transaction): Promise<RetentionPlan> {
  const retentionDays = options.retentionDays ?? retentionDaysFrom(process.env.DESIGN_RETENTION_DAYS);
  const now = options.now ?? new Date();

  // Every organization's rows are read, so a file shared across a boundary can never look unused.
  const rows = await loadVersions(undefined, tx);
  const removed = await removedVersionIds(tx);

  const byDesign = new Map<string, VersionRow[]>();
  const byFile = new Map<string, VersionRow[]>();
  for (const row of rows) {
    byDesign.set(row.deliverableId, [...(byDesign.get(row.deliverableId) ?? []), row]);
    const identity = identityOf(row);
    if (identity) byFile.set(identity, [...(byFile.get(identity) ?? []), row]);
  }

  const verdictOf = (row: VersionRow): RetentionVerdict =>
    classifyVersion(
      row,
      byDesign.get(row.deliverableId)!,
      {
        requiresApproval: row.requiresApproval,
        underReview: (row.statusName ?? '').trim().toLowerCase() === 'under review',
        completed: row.isCompleted === true,
        completedAt: row.isCompleted === true ? row.taskUpdatedAt : null,
      },
      now,
      retentionDays,
    );

  const excluded: Partial<Record<FileExclusion, number>> = {};
  const exclude = (reason: FileExclusion) => {
    excluded[reason] = (excluded[reason] ?? 0) + 1;
  };
  const inScope = (row: VersionRow) => !options.organizationId || row.organizationId === options.organizationId;

  const candidates: EligibleFile[] = [];
  const judged = new Set<string>();
  for (const row of rows) {
    if (!inScope(row)) continue;
    if (removed.has(row.id)) {
      exclude('ALREADY_REMOVED');
      continue;
    }
    const identity = identityOf(row);
    if (!identity) {
      exclude('NO_STORED_FILE');
      continue;
    }
    if (judged.has(identity)) continue;
    judged.add(identity);

    const sharing = byFile.get(identity)!.filter((v) => !removed.has(v.id));
    const verdicts = sharing.map((v) => ({ row: v, verdict: verdictOf(v) }));
    const keeping = verdicts.find((v) => !v.verdict.eligible);
    const foreign = sharing.some((v) => v.organizationId !== row.organizationId);
    if (keeping || foreign) {
      // Each version in scope is counted once: with its own reason, or as sharing a file something else needs.
      for (const { row: version, verdict } of verdicts) {
        if (!inScope(version)) continue;
        exclude(verdict.eligible ? 'SHARED_REFERENCE' : verdict.exclusion);
      }
      continue;
    }
    candidates.push({
      organizationId: row.organizationId,
      identity,
      kind: kindOf(row),
      fileSize: Math.max(0, ...sharing.map((v) => v.fileSize ?? 0)),
      versions: verdicts.map(({ row: version, verdict }) => ({
        id: version.id,
        reason: (verdict as { reason: RetentionReason }).reason,
        since: (verdict as { since: Date }).since,
      })),
    });
  }

  const shared = await usedElsewhere(
    candidates.map((c) => c.identity),
    tx,
  );
  const eligible = candidates.filter((c) => {
    if (!shared.has(c.identity)) return true;
    for (let i = 0; i < c.versions.length; i++) exclude('SHARED_REFERENCE');
    return false;
  });

  return { retentionDays, eligible, excluded };
}

/** Where a file kept on this server is. Refuses a stored key that would lead outside its storage folder. */
function serverPathOf(file: EligibleFile): string {
  if (file.kind === 'PRIVATE') return privatePathOf(file.identity);
  const root = path.resolve(new LocalStorageProvider().rootDir);
  const absolute = path.resolve(root, file.identity);
  // Only inside the uploads folder, and never the private folder, whatever a stored key says.
  if (!absolute.startsWith(root + path.sep) || absolute.startsWith(privateRoot() + path.sep)) {
    throw new Error('The stored path is outside the uploads folder');
  }
  return absolute;
}

/** The size of the file on disk, or null when there is no such file. Only reads. */
async function sizeOnServer(file: EligibleFile): Promise<number | null> {
  try {
    const stat = await fs.stat(serverPathOf(file));
    return stat.isFile() ? stat.size : null;
  } catch {
    return null;
  }
}

async function measure(plan: RetentionPlan): Promise<RetentionReport> {
  const confirmed = { files: 0, bytes: 0, privateBytes: 0, localBytes: 0 };
  const driveUnverified = { files: 0, estimatedBytes: 0 };
  let missingOnServer = 0;
  for (const file of plan.eligible) {
    if (file.kind === 'DRIVE') {
      driveUnverified.files += 1;
      driveUnverified.estimatedBytes += file.fileSize;
      continue;
    }
    const size = await sizeOnServer(file);
    if (size === null) {
      missingOnServer += 1;
      continue;
    }
    confirmed.files += 1;
    confirmed.bytes += size;
    if (file.kind === 'PRIVATE') confirmed.privateBytes += size;
    else confirmed.localBytes += size;
  }
  return { ...plan, confirmed, driveUnverified, missingOnServer };
}

/** What cleanup would remove and what it would keep. Changes nothing: the database transaction is read-only. */
export async function retentionReport(options: RetentionOptions = {}): Promise<RetentionReport> {
  const plan = await sequelize.transaction(async (tx: Transaction) => {
    await sequelize.query('SET TRANSACTION READ ONLY', { transaction: tx });
    return evaluate(options, tx);
  });
  return measure(plan);
}

type Removal = 'removed' | 'not-managed';

async function removeFile(file: EligibleFile): Promise<Removal> {
  if (file.kind === 'DRIVE') {
    const provider = await getOrganizationStorageProvider(file.organizationId);
    if (!(provider instanceof GoogleDriveStorageProvider)) {
      throw new Error('Google Drive is not connected');
    }
    return (await provider.trashIfManaged(file.identity)) ? 'removed' : 'not-managed';
  }

  const absolute = serverPathOf(file);
  try {
    await fs.unlink(absolute);
  } catch (err) {
    // Already gone counts as removed.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return 'removed';
}

export interface CleanupSummary {
  removed: number;
  failed: number;
  /** Drive files without Flowtrium's tag, left untouched. */
  notManaged: number;
  skipped: number;
}

/** Removes the eligible files. Refuses unless cleanup has been explicitly enabled. */
export async function runRetentionCleanup(options: RetentionOptions = {}): Promise<CleanupSummary> {
  if (!cleanupEnabled()) {
    throw new Error(CLEANUP_DISABLED);
  }
  const summary: CleanupSummary = { removed: 0, failed: 0, notManaged: 0, skipped: 0 };
  const planned = await retentionReport(options);

  for (const candidate of planned.eligible) {
    await sequelize.transaction(async (tx: Transaction) => {
      // The same lock the Drive copy takes, so a file is never copied and removed at once.
      const lock = await sequelize.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext(:name)) AS "locked"',
        {
          replacements: { name: `design-drive-sync:${candidate.identity}` },
          type: QueryTypes.SELECT,
          transaction: tx,
        },
      );
      if (!lock[0]?.locked) {
        summary.skipped += 1;
        return;
      }
      // Submissions, uploads and decisions lock the task row. Holding it, the file is judged again before removal.
      const versions = await TaskDeliverableVersion.findAll({
        where: { id: { [Op.in]: candidate.versions.map((v) => v.id) } },
        attributes: ['deliverableId'],
        transaction: tx,
      });
      const deliverables = await TaskDeliverable.findAll({
        where: { id: { [Op.in]: versions.map((v) => v.deliverableId) } },
        attributes: ['taskId'],
        transaction: tx,
      });
      await Task.findAll({
        where: { id: { [Op.in]: deliverables.map((d) => d.taskId) } },
        transaction: tx,
        lock: tx.LOCK.UPDATE,
      });
      const current = (await evaluate({ ...options, organizationId: candidate.organizationId }, tx)).eligible.find(
        (file) => file.identity === candidate.identity,
      );
      if (!current) {
        summary.skipped += 1;
        return;
      }

      let failure: string | null = null;
      try {
        if ((await removeFile(current)) === 'not-managed') {
          summary.notManaged += 1;
          return;
        }
      } catch (err) {
        failure = err instanceof Error ? err.message : 'unknown error';
      }

      for (const version of current.versions) {
        const existing = await DesignFileExpiration.findOne({ where: { versionId: version.id }, transaction: tx });
        const values = {
          organizationId: current.organizationId,
          versionId: version.id,
          storageKind: current.kind,
          storageKey: current.identity,
          fileSize: current.fileSize,
          reason: version.reason,
          status: failure ? 'FAILED' : 'DELETED',
          attempts: (existing?.attempts ?? 0) + 1,
          lastError: failure,
          expiredAt: failure ? null : new Date(),
        };
        if (existing) await existing.update(values, { transaction: tx });
        else await DesignFileExpiration.create(values, { transaction: tx });
      }
      if (failure) {
        summary.failed += 1;
        console.error('[DesignRetention] removal failed; it will be retried:', JSON.stringify({
          organizationId: current.organizationId,
          kind: current.kind,
          message: failure,
        }));
      } else {
        summary.removed += 1;
      }
    });
  }
  return summary;
}
