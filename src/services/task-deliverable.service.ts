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
import { createActivityLog, getAssignedStatus, getUnderReviewStatus } from './task-activity.service';
import { canDecideDesignVersion } from './design-decision-rights';
import { Task } from '../models/task.model';
import { TaskComment } from '../models/task-comment.model';
import { StorageProvider, driveIdOf, getStorageProvider, getOrganizationStorageProvider, generateStorageKey } from './storage.service';
import { GoogleDriveStorageProvider, DriveFileStream } from './google-drive-storage.provider';

const taskAuthorization = new TaskAuthorizationService();

const USER_ATTRS = ['id', 'name', 'email', 'avatar'];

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
    if (driveIdOf(j) && taskId && j.deliverableId) {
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

function toDeliverableJson(deliverable: TaskDeliverable): Record<string, unknown> {
  const j = deliverable.toJSON() as any;
  const versions: any[] = (j.versions || []).slice();
  versions.sort((a, b) => Number(b.versionNumber) - Number(a.versionNumber));
  const latest = versions.length > 0 ? versions[0] : null;
  return {
    id: j.id,
    taskId: j.taskId,
    name: j.name,
    description: j.description,
    requiresApproval: j.requiresApproval,
    deliveryType: latest ? latest.deliveryType : null,
    approvalStatus: j.approvalStatus,
    latestVersionNumber: j.latestVersionNumber,
    latestVersion: toVersionJson(latest, j.taskId),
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

  return rows.map(toDeliverableJson);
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

  const record = await loadDeliverable(organizationId, taskId, deliverableId);
  return toDeliverableJson(record);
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

    await createActivityLog(
      organizationId,
      taskId,
      userId,
      TaskActivityAction.CREATED,
      {
        type: 'DELIVERABLE_CREATED',
        deliverableId: record.id,
        name: record.name,
        requiresApproval: record.requiresApproval,
      },
      tx,
    );

    return record;
  }).then((record) => toDeliverableJson(record));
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

  const record = await TaskDeliverable.findOne({
    where: { id: deliverableId, taskId, organizationId },
  });
  if (!record) {
    throw new Error('Deliverable not found');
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
      const latest = await TaskDeliverableVersion.findOne({
        where: { organizationId, deliverableId },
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

    return record;
  }).then(() => loadDeliverable(organizationId, taskId, deliverableId)).then(toDeliverableJson);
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

  const deliverable = await loadDeliverable(organizationId, taskId, deliverableId);

  const rows = await TaskDeliverableVersion.findAll({
    where: { organizationId, deliverableId },
    include: USER_INCLUDES,
    order: [['versionNumber', 'ASC']],
  });

  // Each version says whether this viewer may decide it, using the rule the decision endpoint enforces.
  const isOwner = userRole === Role.OWNER;
  const canApproveStage = taskAuthorization.canApproveStage(ctx, 'manager');
  return rows.map((row) => {
    const canDecide = canDecideDesignVersion({
      requiresApproval: deliverable.requiresApproval,
      pending: row.approvalStatus === DeliverableApprovalState.PENDING_APPROVAL,
      latest: row.versionNumber === deliverable.latestVersionNumber,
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

  await loadDeliverable(organizationId, taskId, deliverableId);
  const record = await loadVersion(organizationId, deliverableId, versionId);
  return toVersionJson(record, taskId) as Record<string, unknown>;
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
    return await sequelize.transaction(async (tx: Transaction) => {
      // Row lock on the deliverable serializes concurrent uploads so each new
      // version gets a unique, gap-free version number.
      const deliverable = await TaskDeliverable.findOne({
        where: { id: deliverableId, taskId, organizationId },
        transaction: tx,
        lock: tx.LOCK.UPDATE,
      });
      if (!deliverable) {
        throw new Error('Deliverable not found');
      }

      const versionNumber = (deliverable.latestVersionNumber ?? 0) + 1;
      const requiresApproval = deliverable.requiresApproval;
      const approvalStatus: DeliverableApprovalState | null = requiresApproval
        ? DeliverableApprovalState.PENDING_APPROVAL
        : null;
      const submittedAt = requiresApproval ? new Date() : null;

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
          approvalStatus,
          submittedBy: requiresApproval ? userId : null,
          submittedAt,
          uploadedBy: userId,
          driveFileId,
        },
        { transaction: tx },
      );

      await deliverable.update(
        {
          latestVersionNumber: versionNumber,
          approvalStatus: requiresApproval ? DeliverableApprovalState.PENDING_APPROVAL : null,
          updatedBy: userId,
        },
        { transaction: tx },
      );

      await createActivityLog(
        organizationId,
        taskId,
        userId,
        TaskActivityAction.DELIVERABLE_UPLOADED,
        {
          deliverableId,
          versionId: version.id,
          versionNumber,
          originalName,
          deliveryType,
        },
        tx,
      );

      if (requiresApproval) {
        await createActivityLog(
          organizationId,
          taskId,
          userId,
          TaskActivityAction.DELIVERABLE_SUBMITTED,
          {
            deliverableId,
            versionId: version.id,
            versionNumber,
          },
          tx,
        );
      }

      return version;
    }).then((version) => loadVersion(organizationId, deliverableId, version.id)).then(
      (version) => toVersionJson(version, taskId) as Record<string, unknown>,
    );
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

async function assertDecisionAllowed(
  organizationId: string,
  taskId: string,
  deliverable: TaskDeliverable,
  version: TaskDeliverableVersion,
): Promise<void> {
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

  const deliverable = await TaskDeliverable.findOne({
    where: { id: deliverableId, taskId, organizationId },
  });
  if (!deliverable) {
    throw new Error('Deliverable not found');
  }

  const version = await TaskDeliverableVersion.findOne({
    where: { id: versionId, deliverableId, organizationId },
  });
  if (!version) {
    throw new Error('Version not found');
  }

  // Nobody decides on a design they uploaded themselves, except the Owner.
  if (version.uploadedBy === userId && userRole !== Role.OWNER) {
    throw new Error('Forbidden');
  }

  await assertDecisionAllowed(organizationId, taskId, deliverable, version);

  return sequelize.transaction(async (tx: Transaction) => {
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

    void notifyDesignDecision(organizationId, taskId, userId, version.uploadedBy, nextStatus, comment);
    return version;
  }).then((saved) => loadVersion(organizationId, deliverableId, saved.id)).then(
    (saved) => toVersionJson(saved, taskId) as Record<string, unknown>,
  );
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

  if (deliverableIds.length > 0) {
    const versions = await TaskDeliverableVersion.findAll({
      where: { organizationId, deliverableId: { [Op.in]: deliverableIds } },
      attributes: ['id', 'deliverableId', 'versionNumber', 'approvalStatus'],
      order: [['versionNumber', 'DESC']],
      transaction,
    });
    for (const version of versions) {
      if (!latestByDeliverable.has(version.deliverableId)) {
        latestByDeliverable.set(version.deliverableId, version);
      }
    }
  }

  const blockingDeliverables: BlockingDeliverableInfo[] = [];
  let approvedCount = 0;

  for (const deliverable of deliverables) {
    const latest = latestByDeliverable.get(deliverable.id) || null;
    const isApproved =
      !!latest && latest.approvalStatus === DeliverableApprovalState.APPROVED;
    if (isApproved) {
      approvedCount += 1;
    } else {
      blockingDeliverables.push({
        id: deliverable.id,
        name: deliverable.name,
        approvalStatus: latest ? latest.approvalStatus : null,
        latestVersionNumber: latest ? latest.versionNumber : deliverable.latestVersionNumber,
      });
    }
  }

  return {
    canApprove: blockingDeliverables.length === 0,
    requiredCount: deliverables.length,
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

  await loadDeliverable(organizationId, taskId, deliverableId);

  const record = await TaskDeliverableVersion.findOne({
    where: { id: versionId, deliverableId, organizationId },
  });
  if (!record) {
    throw new Error('Version not found');
  }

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