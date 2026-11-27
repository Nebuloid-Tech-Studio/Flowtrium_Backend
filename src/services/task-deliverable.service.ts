import { notifyDesignDecision } from './task-notifications.service';
import { Op, Transaction, QueryTypes } from 'sequelize';
import path from 'path';
import sequelize from '../config/database';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { User } from '../models/user.model';
import { AttachmentType, DeliverableApprovalState, Role, TaskActivityAction } from '../types';
import { BlockingDeliverableInfo } from '../utils/task-service-error';
import { TaskAuthorizationService } from './task-authorization.service';
import { createActivityLog, findTaskStatusByName, getAssignedStatus, getUnderReviewStatus } from './task-activity.service';
import { canDecideDesignVersion } from './design-decision-rights';
import {
  DraftAccess,
  canSeeDeliverable,
  canSeeVersion,
  isAssigneeDraft,
  isDraft,
  workingDraft,
} from './design-visibility';
import { integratorsFor } from './design-submission.service';
import { TaskIntegration } from '../models/task-integration.model';
import type { TaskAccessContext } from './task-authorization.service';
import { Task } from '../models/task.model';
import { TaskComment } from '../models/task-comment.model';
import { StorageProvider, driveIdOf, getStorageProvider, getOrganizationStorageProvider, generateStorageKey } from './storage.service';
import { GoogleDriveStorageProvider, DriveFileStream } from './google-drive-storage.provider';

const taskAuthorization = new TaskAuthorizationService();

const USER_ATTRS = ['id', 'name', 'email', 'avatar'];

export const DESIGNS_LOCKED_IN_REVIEW =
  'This task is under review. Designs can be changed once the review is finished.';
export const DESIGN_NOT_IN_REVIEW =
  'This design is not part of an active review. It can be decided once the task is submitted for review.';
export const NO_DRAFT_TO_REMOVE = 'There is no unsubmitted draft to remove';
export const DRAFT_NOT_ANNOTATABLE = 'Comments can be added once the design is submitted';

/** Submitted versions only. A version with no status was submitted and needs no approval. */
const SUBMITTED_VERSION = {
  [Op.or]: [{ approvalStatus: null }, { approvalStatus: { [Op.ne]: DeliverableApprovalState.DRAFT } }],
};

const USER_INCLUDES = [
  { model: User, as: 'uploader', attributes: USER_ATTRS },
  { model: User, as: 'submitter', attributes: USER_ATTRS },
  { model: User, as: 'decider', attributes: USER_ATTRS },
];

const DELIVERABLE_INCLUDE = [
  {
    model: TaskDeliverableVersion,
    as: 'versions',
    separate: true,
    order: [['versionNumber', 'DESC'] as [string, string]],
    include: USER_INCLUDES,
  },
];

function isAttachmentType(value: unknown): value is AttachmentType {
  return typeof value === 'string' && Object.values(AttachmentType).includes(value as AttachmentType);
}

export function toVersionJson(version: TaskDeliverableVersion | Record<string, unknown> | null, taskId?: string): Record<string, unknown> | null {
  if (!version) {
    return null;
  }
  const j = typeof (version as any).toJSON === 'function' ? (version as any).toJSON() : version;
  let url = j.url;
  if (!url) {
    // A draft never gets a public address: only the signed-in download route, which checks who is asking.
    if ((driveIdOf(j) || isDraft(j)) && taskId && j.deliverableId) {
      url = `/api/tasks/${taskId}/deliverables/${j.deliverableId}/versions/${j.id}/download`;
    } else {
      const provider = getStorageProvider();
      url = provider.getPublicUrl ? provider.getPublicUrl(j.storageKey) : null;
    }
  }
  return {
    id: j.id,
    deliverableId: j.deliverableId,
    versionNumber: j.versionNumber,
    deliveryType: j.deliveryType,
    originalName: j.originalName,
    fileName: j.fileName,
    storageKey: j.storageKey,
    mimeType: j.mimeType,
    fileSize: j.fileSize,
    url,
    approvalStatus: j.approvalStatus,
    uploadedBy: j.uploadedBy,
    uploader: j.uploader || null,
    submittedBy: j.submittedBy,
    submitter: j.submitter || null,
    decidedBy: j.decidedBy,
    decider: j.decider || null,
    decisionComment: j.decisionComment,
    decidedAt: j.decidedAt,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
}

function accessFor(ctx: TaskAccessContext, integratedBy: number | null): DraftAccess {
  return { viewerId: ctx.userId, taskAssigneeId: ctx.task?.assigneeId ?? null, integratedBy };
}

/**
 * One design as this viewer sees it. `latestVersion` is the newest version they may see: the working draft for its
 * author, the latest submitted version for reviewers. While it is a draft, `lastSubmittedVersion` carries what was
 * submitted before, with the reviewer's feedback.
 */
function toDeliverableJson(deliverable: TaskDeliverable, access: DraftAccess): Record<string, unknown> {
  const j = deliverable.toJSON() as any;
  const versions: any[] = (j.versions || [])
    .filter((v: any) => canSeeVersion(v, access))
    .sort((a: any, b: any) => Number(b.versionNumber) - Number(a.versionNumber));
  const latest = versions.length > 0 ? versions[0] : null;
  const submitted = latest && isDraft(latest) ? (versions.find((v) => !isDraft(v)) ?? null) : null;
  return {
    id: j.id,
    taskId: j.taskId,
    name: j.name,
    description: j.description,
    requiresApproval: j.requiresApproval,
    deliveryType: latest ? latest.deliveryType : null,
    approvalStatus: latest ? latest.approvalStatus : null,
    latestVersionNumber: latest ? latest.versionNumber : null,
    latestVersion: toVersionJson(latest, j.taskId),
    lastSubmittedVersion: toVersionJson(submitted, j.taskId),
    sortOrder: j.sortOrder,
    createdBy: j.createdBy,
    updatedBy: j.updatedBy,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
}

async function loadDeliverable(
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<TaskDeliverable> {
  const record = await TaskDeliverable.findOne({
    where: { id: deliverableId, taskId, organizationId },
    include: DELIVERABLE_INCLUDE,
  });
  if (!record) {
    throw new Error('Deliverable not found');
  }
  return record;
}

/** A design this viewer may see. Someone else's unsubmitted design answers exactly like one that does not exist. */
async function loadVisibleDeliverable(
  ctx: TaskAccessContext,
  taskId: string,
  deliverableId: string,
): Promise<{ record: TaskDeliverable; access: DraftAccess }> {
  const record = await loadDeliverable(ctx.organizationId, taskId, deliverableId);
  const integrators = await integratorsFor(ctx.organizationId, taskId);
  const access = accessFor(ctx, integrators.get(record.id) ?? null);
  if (!canSeeDeliverable(record, (record as any).versions ?? [], access)) {
    throw new Error('Deliverable not found');
  }
  return { record, access };
}

async function loadVersion(
  organizationId: string,
  deliverableId: string,
  versionId: string,
): Promise<TaskDeliverableVersion> {
  const record = await TaskDeliverableVersion.findOne({
    where: { id: versionId, deliverableId, organizationId },
    include: USER_INCLUDES,
  });
  if (!record) {
    throw new Error('Version not found');
  }
  return record;
}

/** A version this viewer may see. Used by every route that returns a design, its file or its comments. */
export async function loadVisibleVersion(
  ctx: TaskAccessContext,
  taskId: string,
  deliverableId: string,
  versionId: string,
): Promise<TaskDeliverableVersion> {
  const { access } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
  const version = await loadVersion(ctx.organizationId, deliverableId, versionId);
  if (!canSeeVersion(version, access)) {
    throw new Error('Version not found');
  }
  return version;
}

async function isInReview(organizationId: string, task: { statusId: string } | null): Promise<boolean> {
  const underReview = await findTaskStatusByName(organizationId, 'Under Review');
  return !!task && !!underReview && task.statusId === underReview.id;
}

/**
 * Locks the task row for a draft change. A submission takes the same lock, so an upload either lands before it (and is
 * published with it) or sees the task under review and is refused.
 */
async function lockTaskForDrafting(organizationId: string, taskId: string, tx: Transaction): Promise<void> {
  const task = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
  if (!task) {
    throw new Error('Task not found');
  }
  if (await isInReview(organizationId, task)) {
    throw new Error(DESIGNS_LOCKED_IN_REVIEW);
  }
}

/** Removes the stored files of deleted versions, keeping any file another version still points to. */
async function removeUnusedFiles(
  organizationId: string,
  removed: Array<{ storageKey: string | null; driveFileId: string | null }>,
): Promise<void> {
  const keys = removed
    .map((v) => v.driveFileId || v.storageKey)
    .filter((k): k is string => typeof k === 'string' && k.length > 0);
  if (keys.length === 0) return;
  const stillUsed = await TaskDeliverableVersion.findAll({
    where: { organizationId, [Op.or]: [{ storageKey: { [Op.in]: keys } }, { driveFileId: { [Op.in]: keys } }] },
    attributes: ['storageKey', 'driveFileId'],
  });
  const inUse = new Set(stillUsed.flatMap((v) => [v.storageKey, v.driveFileId]));
  const provider = await getOrganizationStorageProvider(organizationId);
  for (const key of keys) {
    if (inUse.has(key)) continue;
    try {
      await provider.remove(key);
    } catch (err) {
      console.error('Failed to remove a replaced design file:', err);
    }
  }
}

export async function listDeliverables(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<Array<Record<string, unknown>>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const rows = await TaskDeliverable.findAll({
    where: { organizationId, taskId },
    include: DELIVERABLE_INCLUDE,
    order: [
      ['sortOrder', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  });
  const integrators = await integratorsFor(organizationId, taskId);

  return rows
    .map((row) => ({ row, access: accessFor(ctx, integrators.get(row.id) ?? null) }))
    .filter(({ row, access }) => canSeeDeliverable(row, (row as any).versions ?? [], access))
    .map(({ row, access }) => toDeliverableJson(row, access));
}

export async function getDeliverable(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const { record, access } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
  return toDeliverableJson(record, access);
}

export async function createDeliverable(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  data: {
    name: string;
    description?: string | null;
    requiresApproval?: boolean;
    sortOrder?: number | null;
  },
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canUpload(ctx)) {
    throw new Error('Forbidden');
  }

  return sequelize.transaction(async (tx: Transaction) => {
    await lockTaskForDrafting(organizationId, taskId, tx);
    let sortOrder = data.sortOrder;
    if (sortOrder === undefined || sortOrder === null) {
      const max = (await TaskDeliverable.max('sortOrder', {
        where: { organizationId, taskId },
      })) as number | null;
      sortOrder = (max ?? -1) + 1;
    }

    const record = await TaskDeliverable.create(
      {
        organizationId,
        taskId,
        name: data.name,
        description: data.description || null,
        requiresApproval: data.requiresApproval ?? false,
        approvalStatus: null,
        latestVersionNumber: null,
        sortOrder,
        createdBy: userId,
      },
      { transaction: tx },
    );

    // Nothing is logged: a new design is private until the task is submitted.
    return record;
  }).then((record) => toDeliverableJson(record, accessFor(ctx, null)));
}

export async function updateDeliverable(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  data: {
    name?: string;
    description?: string | null;
    requiresApproval?: boolean;
    sortOrder?: number | null;
  },
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canEditTask(ctx)) {
    throw new Error('Forbidden');
  }

  const { record, access } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
  if (
    data.requiresApproval !== undefined &&
    data.requiresApproval !== record.requiresApproval &&
    (await isInReview(organizationId, ctx.task))
  ) {
    throw new Error(DESIGNS_LOCKED_IN_REVIEW);
  }

  return sequelize.transaction(async (tx: Transaction) => {
    const updates: Record<string, unknown> = {};
    const changes: Array<{ field: string; old: unknown; new: unknown }> = [];

    if (data.name !== undefined && data.name !== record.name) {
      changes.push({ field: 'name', old: record.name, new: data.name });
      updates.name = data.name;
    }
    if (data.description !== undefined && data.description !== record.description) {
      changes.push({ field: 'description', old: record.description, new: data.description });
      updates.description = data.description;
    }
    if (data.requiresApproval !== undefined && data.requiresApproval !== record.requiresApproval) {
      changes.push({ field: 'requiresApproval', old: record.requiresApproval, new: data.requiresApproval });
      updates.requiresApproval = data.requiresApproval;
    }
    if (data.sortOrder !== undefined && data.sortOrder !== record.sortOrder) {
      changes.push({ field: 'sortOrder', old: record.sortOrder, new: data.sortOrder });
      updates.sortOrder = data.sortOrder;
    }

    if (Object.keys(updates).length === 0) {
      return record;
    }

    if (data.requiresApproval === true && record.requiresApproval === false) {
      // Only a submitted version can start waiting for approval; a draft waits for its submission.
      const latest = await TaskDeliverableVersion.findOne({
        where: { organizationId, deliverableId, ...SUBMITTED_VERSION },
        order: [['versionNumber', 'DESC']],
        transaction: tx,
      });
      let currentStatus: DeliverableApprovalState | null = null;
      if (latest) {
        if (!latest.approvalStatus) {
          await latest.update(
            {
              approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
              submittedBy: userId,
              submittedAt: new Date(),
            },
            { transaction: tx },
          );
        }
        currentStatus = latest.approvalStatus;
      }
      updates.approvalStatus = currentStatus;
    } else if (data.requiresApproval === false && record.requiresApproval === true) {
      updates.approvalStatus = null;
    }

    updates.updatedBy = userId;
    await record.update(updates, { transaction: tx });

    if (record.latestVersionNumber !== null) {
      await createActivityLog(
        organizationId,
        taskId,
        userId,
        TaskActivityAction.UPDATED,
        {
          type: 'DELIVERABLE_UPDATED',
          deliverableId: record.id,
          changes,
        },
        tx,
      );
    }

    return record;
  })
    .then(() => loadDeliverable(organizationId, taskId, deliverableId))
    .then((saved) => toDeliverableJson(saved, access));
}

export async function deleteDeliverable(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<void> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canEditTask(ctx)) {
    throw new Error('Forbidden');
  }

  await loadVisibleDeliverable(ctx, taskId, deliverableId);
  const record = await TaskDeliverable.findOne({
    where: { id: deliverableId, taskId, organizationId },
    include: [
      {
        model: TaskDeliverableVersion,
        as: 'versions',
        attributes: ['id', 'storageKey', 'driveFileId'],
      },
    ],
  });
  if (!record) {
    throw new Error('Deliverable not found');
  }

  if (record.approvalStatus !== null && record.approvalStatus !== DeliverableApprovalState.DRAFT) {
    throw new Error('Cannot delete a deliverable that has entered the approval workflow');
  }

  return sequelize.transaction(async (tx: Transaction) => {
    if (record.latestVersionNumber !== null) {
      await createActivityLog(
        organizationId,
        taskId,
        userId,
        TaskActivityAction.UPDATED,
        {
          type: 'DELIVERABLE_DELETED',
          deliverableId: record.id,
        },
        tx,
      );
    }

    await record.destroy({ transaction: tx });
  }).then(async () => {
    const provider = await getOrganizationStorageProvider(organizationId);
    const keys: string[] = (record as any).versions
      ?.map((v: any) => v.driveFileId || v.storageKey)
      .filter((k: unknown): k is string => typeof k === 'string' && k.length > 0) ?? [];
    if (keys.length === 0) return;
    // An integrated design shares its file with the subtask it came from: keep any file still in use.
    const stillUsed = await TaskDeliverableVersion.findAll({
      where: {
        organizationId,
        deliverableId: { [Op.ne]: record.id },
        [Op.or]: [{ storageKey: { [Op.in]: keys } }, { driveFileId: { [Op.in]: keys } }],
      },
      attributes: ['storageKey', 'driveFileId'],
    });
    const inUse = new Set(stillUsed.flatMap((v) => [v.storageKey, v.driveFileId]));
    for (const key of keys) {
      if (!inUse.has(key)) {
        await provider.remove(key);
      }
    }
  });
}

export async function listVersions(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<Array<Record<string, unknown>>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const { record: deliverable, access } = await loadVisibleDeliverable(ctx, taskId, deliverableId);

  const rows = await TaskDeliverableVersion.findAll({
    where: { organizationId, deliverableId },
    include: USER_INCLUDES,
    order: [['versionNumber', 'ASC']],
  });

  // Each version says whether this viewer may decide it, using the rule the decision endpoint enforces.
  const isOwner = userRole === Role.OWNER;
  const canApproveStage = taskAuthorization.canApproveStage(ctx, 'manager');
  const inReviewRound = await isInReview(organizationId, ctx.task);
  return rows
    .filter((row) => canSeeVersion(row, access))
    .map((row) => {
      const canDecide = canDecideDesignVersion({
        requiresApproval: deliverable.requiresApproval,
        pending: row.approvalStatus === DeliverableApprovalState.PENDING_APPROVAL,
        latest: row.versionNumber === deliverable.latestVersionNumber,
        inReviewRound,
        canApproveStage,
        isAssignee: ctx.isAssignee,
        isOwner,
        isUploader: row.uploadedBy === userId,
      });
      return { ...(toVersionJson(row, taskId) as Record<string, unknown>), canDecide };
    });
}

export async function getVersion(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const record = await loadVisibleVersion(ctx, taskId, deliverableId, versionId);
  return toVersionJson(record, taskId) as Record<string, unknown>;
}

/**
 * Discards the viewer's unsubmitted draft. Submitted versions and their history stay; a design that was never
 * submitted disappears with its draft.
 */
export async function removeDraft(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<void> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx) || !taskAuthorization.canUpload(ctx)) {
    throw new Error('Forbidden');
  }
  const { access } = await loadVisibleDeliverable(ctx, taskId, deliverableId);

  const removed = await sequelize.transaction(async (tx: Transaction) => {
    // The task lock keeps a submission from publishing the draft while it is being removed.
    await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
    const deliverable = await TaskDeliverable.findOne({
      where: { id: deliverableId, taskId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!deliverable) {
      throw new Error('Deliverable not found');
    }
    const versions = await TaskDeliverableVersion.findAll({ where: { organizationId, deliverableId }, transaction: tx });
    const draft = workingDraft(versions, deliverable.latestVersionNumber, access);
    if (!draft) {
      throw new Error(NO_DRAFT_TO_REMOVE);
    }
    await draft.destroy({ transaction: tx });
    if (versions.length === 1) {
      await TaskIntegration.destroy({ where: { organizationId, deliverableId }, transaction: tx });
      await deliverable.destroy({ transaction: tx });
    }
    return { storageKey: draft.storageKey, driveFileId: draft.driveFileId };
  });

  await removeUnusedFiles(organizationId, [removed]);
}

export interface VersionUploadInput {
  file?: {
    originalname: string;
    mimetype: string;
    size: number;
    buffer: Buffer;
  } | null;
  deliveryType?: unknown;
  url?: string | null;
  name?: string | null;
}

export async function createVersion(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  input: VersionUploadInput,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canUpload(ctx)) {
    throw new Error('Forbidden');
  }

  if (input.deliveryType !== undefined && input.deliveryType !== null && !isAttachmentType(input.deliveryType)) {
    throw new Error('Invalid delivery type');
  }

  // Checked before the file is stored; checked again under the task lock when the version is saved.
  const { access } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
  if (await isInReview(organizationId, ctx.task)) {
    throw new Error(DESIGNS_LOCKED_IN_REVIEW);
  }

  const file = input.file || null;
  const url = input.url && input.url.trim() ? input.url.trim() : null;
  const name = input.name && input.name.trim() ? input.name.trim() : null;

  let deliveryType: AttachmentType;
  let originalName: string;
  let fileName: string | null = null;
  let storageKey: string | null = null;
  let mimeType: string | null = null;
  let fileSize: number | null = null;
  let versionUrl: string | null = null;
  let driveFileId: string | null = null;
  let provider: StorageProvider | null = null;

  if (file) {
    deliveryType = input.deliveryType ? (input.deliveryType as AttachmentType) : AttachmentType.FILE;
    if (deliveryType === AttachmentType.LINK) {
      throw new Error('LINK versions require a URL instead of a file');
    }
    storageKey = generateStorageKey(file.originalname);
    provider = await getOrganizationStorageProvider(organizationId);

    let taskContext: { taskId: string; taskTitle: string; projectId: string; projectName: string; orgName: string } | undefined;
    if (ctx.task) {
      const orgResult = await sequelize.query<{ companyName: string }>(
        `SELECT "companyName" FROM "organization_settings" WHERE "id" = :orgId`,
        { replacements: { orgId: organizationId }, type: QueryTypes.SELECT },
      );
      taskContext = {
        taskId,
        taskTitle: ctx.task.title,
        projectId: ctx.task.projectId,
        projectName: ctx.project?.name ?? 'Project',
        orgName: orgResult[0]?.companyName ?? 'Organization',
      };
    }

    if ('saveAndReturnKey' in provider) {
      driveFileId = await (provider as any).saveAndReturnKey({
        originalName: file.originalname,
        fileName: path.basename(storageKey),
        storageKey,
        mimeType: file.mimetype,
        fileSize: file.size,
        buffer: file.buffer,
        taskContext,
      });
    } else {
      await provider.save({
        originalName: file.originalname,
        fileName: path.basename(storageKey),
        storageKey,
        mimeType: file.mimetype,
        fileSize: file.size,
        buffer: file.buffer,
      });
    }
    if (driveFileId) {
      storageKey = driveFileId;
    }
    originalName = file.originalname;
    fileName = path.basename(storageKey);
    mimeType = file.mimetype;
    fileSize = file.size;
  } else if (url) {
    deliveryType = AttachmentType.LINK;
    originalName = (name || url.split('/')[2] || url).slice(0, 255);
    versionUrl = url;
  } else {
    throw new Error('A file or URL is required');
  }

  try {
    const saved = await sequelize.transaction(async (tx: Transaction) => {
      await lockTaskForDrafting(organizationId, taskId, tx);
      // Row lock on the deliverable serializes concurrent uploads so each new
      // version gets a unique version number.
      const deliverable = await TaskDeliverable.findOne({
        where: { id: deliverableId, taskId, organizationId },
        transaction: tx,
        lock: tx.LOCK.UPDATE,
      });
      if (!deliverable) {
        throw new Error('Deliverable not found');
      }

      // A new upload replaces the uploader's own unsubmitted draft. Submitted versions are never touched.
      const versions = await TaskDeliverableVersion.findAll({
        where: { organizationId, deliverableId },
        transaction: tx,
      });
      const replaced = versions.filter(
        (v) => isDraft(v) && v.versionNumber > (deliverable.latestVersionNumber ?? 0) && canSeeVersion(v, access),
      );
      for (const old of replaced) {
        await old.destroy({ transaction: tx });
      }
      const kept = versions.filter((v) => !replaced.includes(v));
      let versionNumber = Math.max(deliverable.latestVersionNumber ?? 0, ...kept.map((v) => v.versionNumber)) + 1;
      // Version 1 of an integrated design is the one others may see; a replacement is the uploader's own work.
      if (access.integratedBy !== null && versionNumber === 1) versionNumber = 2;

      // Every upload is a private draft. It is published only when the task is submitted for review, so the design
      // row, the task history and notifications are left alone here.
      const version = await TaskDeliverableVersion.create(
        {
          organizationId,
          deliverableId,
          versionNumber,
          deliveryType,
          originalName,
          fileName,
          storageKey,
          mimeType,
          fileSize,
          url: versionUrl,
          approvalStatus: DeliverableApprovalState.DRAFT,
          submittedBy: null,
          submittedAt: null,
          uploadedBy: userId,
          driveFileId,
        },
        { transaction: tx },
      );

      return {
        version,
        replaced: replaced.map((v) => ({ storageKey: v.storageKey, driveFileId: v.driveFileId })),
      };
    });

    await removeUnusedFiles(organizationId, saved.replaced);
    const version = await loadVersion(organizationId, deliverableId, saved.version.id);
    return toVersionJson(version, taskId) as Record<string, unknown>;
  } catch (dbError) {
    if (driveFileId && provider) {
      try {
        await provider.remove(driveFileId);
      } catch {
        // Cleanup failure is logged but does not mask the original DB error
      }
    }
    throw dbError;
  }
}

function assertDecisionAllowed(deliverable: TaskDeliverable, version: TaskDeliverableVersion): void {
  if (!deliverable.requiresApproval) {
    throw new Error('This deliverable does not participate in approval');
  }
  if (version.approvalStatus !== DeliverableApprovalState.PENDING_APPROVAL) {
    throw new Error('Version is not pending approval');
  }
  if (version.versionNumber !== deliverable.latestVersionNumber) {
    throw new Error('Cannot make a decision on a non-current version');
  }
}

/**
 * Keeps the parent task in step with its designs after every design decision.
 *
 * When no required design awaits a decision and at least one required design was rejected or sent back for changes,
 * the task still under review is returned for revision: the same Assigned status and REJECTED transition a task-level
 * rejection uses, so the timeline and approval rules read it as a return. This is state-based, so it is correct whichever
 * decision arrives last, including an approval that completes the set after a rejection.
 *
 * The task row is locked before the designs are counted. Concurrent decisions on different designs therefore run one
 * after another, and each one sees the others' committed decisions. Nothing happens while a design still awaits a
 * decision, when the task is not under review, or when the task no longer exists. Progress is left unchanged, as in a
 * task-level rejection. Resubmitting through the normal review submission returns the task to Under Review.
 */
export async function returnTaskForRevision(
  organizationId: string,
  taskId: string,
  userId: number,
  tx: Transaction,
  options: { repair?: boolean } = {},
): Promise<void> {
  const task = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
  if (!task) return;

  const underReview = await getUnderReviewStatus(organizationId);
  if (task.statusId !== underReview.id) return;

  const awaiting = await TaskDeliverable.count({
    where: { organizationId, taskId, requiresApproval: true, approvalStatus: DeliverableApprovalState.PENDING_APPROVAL },
    transaction: tx,
  });
  if (awaiting > 0) return;

  const blocking = await TaskDeliverable.findOne({
    where: {
      organizationId,
      taskId,
      requiresApproval: true,
      approvalStatus: { [Op.in]: [DeliverableApprovalState.REJECTED, DeliverableApprovalState.CHANGES_REQUESTED] },
    },
    order: [['updatedAt', 'DESC']],
    transaction: tx,
  });
  if (!blocking) return;

  const version = await TaskDeliverableVersion.findOne({
    where: { deliverableId: blocking.id, versionNumber: blocking.latestVersionNumber },
    transaction: tx,
  });
  const reason = version?.decisionComment ?? null;

  const assigned = await getAssignedStatus(organizationId);
  await task.update({ statusId: assigned.id, updatedBy: userId }, { transaction: tx });
  await createActivityLog(
    organizationId,
    taskId,
    userId,
    TaskActivityAction.STATUS_CHANGED,
    {
      transition: 'REJECTED',
      stage: 'manager',
      reason,
      reopened: false,
      source: 'DESIGN',
      decision: blocking.approvalStatus,
      repair: options.repair === true,
      deliverableId: blocking.id,
      versionId: version?.id ?? null,
      versionNumber: blocking.latestVersionNumber,
      fromStatusId: underReview.id,
      toStatusId: assigned.id,
      fromName: underReview.name,
      toName: assigned.name,
    },
    tx,
  );
  // The reviewer's reason is also kept as a task comment, as a task-level rejection does, so the assignee reads it on the task.
  // A historical repair does not add a second comment: the reviewer's reason is already on the design and in the log.
  if (!options.repair && reason && reason.trim()) {
    await TaskComment.create({ organizationId, taskId, userId, comment: reason }, { transaction: tx });
  }
}

async function applyDecision(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
  nextStatus: DeliverableApprovalState,
  comment: string | null,
  action: TaskActivityAction,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  // Designs are decided by whoever may approve the task: the assigner, the project manager, the Owner.
  const isOwnerDecision = userRole === Role.OWNER;
  if (!taskAuthorization.canApproveStage(ctx, 'manager') || (ctx.isAssignee && !isOwnerDecision)) {
    throw new Error('Forbidden');
  }

  const saved = await sequelize.transaction(async (tx: Transaction) => {
    // Task first, then design: the same lock order as uploads and submission. Concurrent decisions run one at a time.
    const task = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
    if (!task) {
      throw new Error('Task not found');
    }

    const deliverable = await TaskDeliverable.findOne({
      where: { id: deliverableId, taskId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!deliverable) {
      throw new Error('Deliverable not found');
    }

    const version = await TaskDeliverableVersion.findOne({
      where: { id: versionId, deliverableId, organizationId },
      transaction: tx,
    });
    // A draft was never submitted: to anyone but its author it does not exist.
    if (!version || (isDraft(version) && version.uploadedBy !== userId)) {
      throw new Error('Version not found');
    }

    // Nobody decides on a design they uploaded themselves, except the Owner.
    if (version.uploadedBy === userId && userRole !== Role.OWNER) {
      throw new Error('Forbidden');
    }

    assertDecisionAllowed(deliverable, version);

    // Submitted designs are decided only while the task is in a review round.
    if (!(await isInReview(organizationId, task))) {
      throw new Error(DESIGN_NOT_IN_REVIEW);
    }

    await version.update(
      {
        approvalStatus: nextStatus,
        decidedBy: userId,
        decisionComment: comment,
        decidedAt: new Date(),
      },
      { transaction: tx },
    );

    await deliverable.update(
      {
        approvalStatus: nextStatus,
        updatedBy: userId,
      },
      { transaction: tx },
    );

    await createActivityLog(
      organizationId,
      taskId,
      userId,
      action,
      {
        deliverableId,
        versionId: version.id,
        versionNumber: version.versionNumber,
        ...(comment ? { decisionComment: comment } : {}),
      },
      tx,
    );

    // Every decision re-checks the parent task: a rejection, a request for changes, or an approval that completes the set.
    await returnTaskForRevision(organizationId, taskId, userId, tx);

    return version;
  });

  // Told only once the decision is saved.
  void notifyDesignDecision(organizationId, taskId, userId, saved.uploadedBy, nextStatus, comment);
  const loaded = await loadVersion(organizationId, deliverableId, saved.id);
  return toVersionJson(loaded, taskId) as Record<string, unknown>;
}

export async function approveVersion(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
): Promise<Record<string, unknown>> {
  return applyDecision(
    userRole,
    userId,
    organizationId,
    taskId,
    deliverableId,
    versionId,
    DeliverableApprovalState.APPROVED,
    null,
    TaskActivityAction.DELIVERABLE_APPROVED,
  );
}

export async function requestChangesVersion(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
  comment: string,
): Promise<Record<string, unknown>> {
  return applyDecision(
    userRole,
    userId,
    organizationId,
    taskId,
    deliverableId,
    versionId,
    DeliverableApprovalState.CHANGES_REQUESTED,
    comment,
    TaskActivityAction.DELIVERABLE_CHANGES_REQUESTED,
  );
}

export async function rejectVersion(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
  comment: string,
): Promise<Record<string, unknown>> {
  return applyDecision(
    userRole,
    userId,
    organizationId,
    taskId,
    deliverableId,
    versionId,
    DeliverableApprovalState.REJECTED,
    comment,
    TaskActivityAction.DELIVERABLE_REJECTED,
  );
}

export interface RequiredDeliverableApprovalState {
  canApprove: boolean;
  requiredCount: number;
  approvedCount: number;
  blockingDeliverables: BlockingDeliverableInfo[];
}

export interface RequiredDeliverableApprovalStateOptions {
  transaction?: Transaction;
  /**
   * When true the required deliverables are locked with SELECT ... FOR UPDATE
   * so a concurrent version upload/decision cannot slip in between the gate
   * check and the final Task Review approval (see approveTask in task-review).
   */
  lock?: boolean;
}

/**
 * Evaluates whether every REQUIRED deliverable (`requiresApproval = true`) of a
 * task has an APPROVED LATEST version. Only the latest version of each
 * deliverable is considered — an older approved version never satisfies the
 * gate. Deliverables with `requiresApproval = false` are ignored entirely.
 */
export async function getRequiredDeliverableApprovalState(
  organizationId: string,
  taskId: string,
  options: RequiredDeliverableApprovalStateOptions = {},
): Promise<RequiredDeliverableApprovalState> {
  const { transaction, lock } = options;
  if (lock && !transaction) {
    throw new Error('Locking the deliverable gate requires a transaction');
  }

  const deliverables = await TaskDeliverable.findAll({
    where: { organizationId, taskId, requiresApproval: true },
    attributes: ['id', 'name', 'latestVersionNumber'],
    transaction,
    lock: lock ? transaction!.LOCK.UPDATE : undefined,
  });

  const deliverableIds = deliverables.map((d) => d.id);
  const latestByDeliverable = new Map<string, TaskDeliverableVersion>();
  const drafts: TaskDeliverableVersion[] = [];

  if (deliverableIds.length > 0) {
    const versions = await TaskDeliverableVersion.findAll({
      where: { organizationId, deliverableId: { [Op.in]: deliverableIds } },
      attributes: ['id', 'deliverableId', 'versionNumber', 'approvalStatus', 'uploadedBy'],
      order: [['versionNumber', 'DESC']],
      transaction,
    });
    for (const version of versions) {
      // The gate reads submitted work only.
      if (isDraft(version)) {
        drafts.push(version);
      } else if (!latestByDeliverable.has(version.deliverableId)) {
        latestByDeliverable.set(version.deliverableId, version);
      }
    }
  }

  // A required design that was never submitted still blocks completion when it is the assignee's work. A stray draft
  // someone else kept to themselves does not hold the task back.
  const neverSubmitted = new Set(
    drafts.map((v) => v.deliverableId).filter((id) => !latestByDeliverable.has(id)),
  );
  const ignored = new Set<string>();
  if (neverSubmitted.size > 0) {
    const task = await Task.findOne({ where: { id: taskId, organizationId }, attributes: ['assigneeId'], transaction });
    const integrators = await integratorsFor(organizationId, taskId, transaction);
    for (const id of neverSubmitted) {
      const assigneeWork = drafts.some(
        (v) => v.deliverableId === id && isAssigneeDraft(v, task?.assigneeId ?? null, integrators.get(id) ?? null),
      );
      if (!assigneeWork) ignored.add(id);
    }
  }

  const blockingDeliverables: BlockingDeliverableInfo[] = [];
  let approvedCount = 0;

  const counted = deliverables.filter((d) => !ignored.has(d.id));
  for (const deliverable of counted) {
    const latest = latestByDeliverable.get(deliverable.id) || null;
    const isApproved =
      !!latest && latest.approvalStatus === DeliverableApprovalState.APPROVED;
    if (isApproved) {
      approvedCount += 1;
    } else {
      blockingDeliverables.push({
        id: deliverable.id,
        // An approver must not learn the name of a draft they cannot open.
        name: neverSubmitted.has(deliverable.id) ? 'An unsubmitted design' : deliverable.name,
        approvalStatus: latest ? latest.approvalStatus : null,
        latestVersionNumber: latest ? latest.versionNumber : deliverable.latestVersionNumber,
      });
    }
  }

  return {
    canApprove: blockingDeliverables.length === 0,
    requiredCount: counted.length,
    approvedCount,
    blockingDeliverables,
  };
}

export async function downloadVersion(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
): Promise<{ stream: import('stream').Readable; mimeType: string; fileName: string } | { filePath: string }> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const record = await loadVisibleVersion(ctx, taskId, deliverableId, versionId);

  const driveId = driveIdOf(record);
  if (driveId) {
    const provider = await getOrganizationStorageProvider(organizationId);
    if (provider instanceof GoogleDriveStorageProvider) {
      return provider.getFileStream(driveId);
    }
  }

  if (record.storageKey) {
    const provider = await getOrganizationStorageProvider(organizationId);
    if ('rootDir' in provider) {
      const pathMod = await import('path');
      return { filePath: pathMod.join((provider as any).rootDir, record.storageKey) };
    }
  }

  throw new Error('File not available for download');
}