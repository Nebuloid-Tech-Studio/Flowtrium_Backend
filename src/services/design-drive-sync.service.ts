/**
 * Copies submitted designs from private storage to the organization's Google Drive.
 *
 * Nothing needs to be recorded to know what is waiting: it is every submitted version whose file is still in private
 * storage, in an organization with Drive connected. So a failed copy is simply picked up again, after a restart too.
 * Submission never waits for Drive and never fails because of it; the design stays downloadable from private storage.
 *
 * No duplicates: one run at a time per file (a PostgreSQL advisory lock, which also holds across server instances), and
 * each Drive file carries a tag for its stored file, so an upload whose answer was lost is found and reused.
 */
import crypto from 'crypto';
import fs from 'fs/promises';
import { Op, QueryTypes, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { DeliverableApprovalState, IntegrationProvider, IntegrationStatus } from '../types';
import { getOrganizationStorageProvider } from './storage.service';
import { GoogleDriveStorageProvider } from './google-drive-storage.provider';
import { PRIVATE_KEY_PREFIX, privatePathOf, removeUnreferencedDesignFiles } from './design-storage';

export type DriveSyncOutcome = 'synced' | 'skipped' | 'failed';

export interface DriveSyncSummary {
  synced: number;
  failed: number;
}

/** The tag Drive keeps with the file. Hashed because Drive limits how long a tag may be. */
export function driveUploadKey(storageKey: string): string {
  return crypto.createHash('sha256').update(storageKey).digest('hex').slice(0, 40);
}

async function pendingFiles(
  organizationId: string | null,
  limit: number,
): Promise<Array<{ organizationId: string; storageKey: string }>> {
  return sequelize.query<{ organizationId: string; storageKey: string }>(
    `SELECT v."organizationId", v."storageKey"
       FROM "task_deliverable_versions" v
       JOIN "organization_integrations" i
         ON i."organizationId" = v."organizationId" AND i."provider" = :provider AND i."status" = :status
      WHERE v."storageKey" LIKE :prefix
        AND v."driveFileId" IS NULL
        AND v."approvalStatus" IS DISTINCT FROM 'DRAFT'
        AND NOT EXISTS (
          SELECT 1 FROM "design_file_expirations" e WHERE e."versionId" = v."id" AND e."status" = 'DELETED'
        )
        ${organizationId ? 'AND v."organizationId" = :organizationId' : ''}
      GROUP BY v."organizationId", v."storageKey"
      ORDER BY random()
      LIMIT :limit`,
    {
      replacements: {
        provider: IntegrationProvider.GOOGLE_DRIVE,
        status: IntegrationStatus.CONNECTED,
        prefix: `${PRIVATE_KEY_PREFIX}%`,
        organizationId,
        limit,
      },
      type: QueryTypes.SELECT,
    },
  );
}

/** The folder names a design is filed under in Drive. */
async function uploadContext(organizationId: string, deliverableId: string, tx: Transaction) {
  const deliverable = await TaskDeliverable.findOne({
    where: { id: deliverableId, organizationId },
    attributes: ['taskId'],
    transaction: tx,
  });
  if (!deliverable) return undefined;
  const task = await Task.findOne({
    where: { id: deliverable.taskId, organizationId },
    attributes: ['id', 'title', 'projectId'],
    transaction: tx,
  });
  if (!task) return undefined;
  const project = await Project.findOne({
    where: { id: task.projectId, organizationId },
    attributes: ['name'],
    transaction: tx,
  });
  const organization = await sequelize.query<{ companyName: string }>(
    `SELECT "companyName" FROM "organization_settings" WHERE "id" = :organizationId`,
    { replacements: { organizationId }, type: QueryTypes.SELECT, transaction: tx },
  );
  return {
    taskId: task.id,
    taskTitle: task.title,
    projectId: task.projectId,
    projectName: project?.name ?? 'Project',
    orgName: organization[0]?.companyName ?? 'Organization',
  };
}

export async function syncDesignFile(organizationId: string, storageKey: string): Promise<DriveSyncOutcome> {
  try {
    const outcome = await sequelize.transaction(async (tx: Transaction): Promise<DriveSyncOutcome> => {
      const lock = await sequelize.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext(:name)) AS "locked"',
        { replacements: { name: `design-drive-sync:${storageKey}` }, type: QueryTypes.SELECT, transaction: tx },
      );
      if (!lock[0]?.locked) return 'skipped';

      // Only a submitted version may leave private storage.
      const version = await TaskDeliverableVersion.findOne({
        where: {
          organizationId,
          storageKey,
          driveFileId: null,
          [Op.or]: [{ approvalStatus: null }, { approvalStatus: { [Op.ne]: DeliverableApprovalState.DRAFT } }],
        },
        transaction: tx,
      });
      if (!version) return 'skipped';

      const provider = await getOrganizationStorageProvider(organizationId);
      if (!(provider instanceof GoogleDriveStorageProvider)) return 'skipped';

      const buffer = await fs.readFile(privatePathOf(storageKey));
      const driveFileId = await provider.saveOnce(driveUploadKey(storageKey), {
        originalName: version.originalName,
        fileName: version.fileName ?? version.originalName,
        storageKey,
        mimeType: version.mimeType ?? 'application/octet-stream',
        fileSize: version.fileSize ?? buffer.length,
        buffer,
        taskContext: await uploadContext(organizationId, version.deliverableId, tx),
      });

      // Every version sharing this file (an integrated copy does) now points to the Drive copy. The versions' own
      // timestamps are history, so they are left as they were.
      const [updated] = await TaskDeliverableVersion.update(
        { driveFileId, storageKey: driveFileId, fileName: driveFileId },
        { where: { organizationId, storageKey }, transaction: tx, silent: true },
      );
      if (updated === 0) {
        // The design was deleted while it was being copied.
        await provider.remove(driveFileId);
        return 'skipped';
      }
      return 'synced';
    });

    if (outcome === 'synced') {
      // Deletes the private file unless a version still points to it.
      await removeUnreferencedDesignFiles(organizationId, [{ storageKey, driveFileId: null }]);
    }
    return outcome;
  } catch (err) {
    console.error('[DesignDriveSync] copy to Google Drive failed; it will be retried:', JSON.stringify({
      organizationId,
      message: err instanceof Error ? err.message : 'unknown error',
    }));
    return 'failed';
  }
}

/** Copies waiting designs, for one organization or for all of them. Never throws. */
export async function syncPendingDesigns(organizationId: string | null = null, limit = 50): Promise<DriveSyncSummary> {
  const summary: DriveSyncSummary = { synced: 0, failed: 0 };
  try {
    for (const file of await pendingFiles(organizationId, limit)) {
      const outcome = await syncDesignFile(file.organizationId, file.storageKey);
      if (outcome === 'synced') summary.synced += 1;
      if (outcome === 'failed') summary.failed += 1;
    }
  } catch (err) {
    console.error('[DesignDriveSync] could not look for waiting designs:', err);
  }
  return summary;
}
