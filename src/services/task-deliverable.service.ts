import { notifyDesignDecision } from './task-notifications.service';
import { Op, Transaction } from 'sequelize';
import path from 'path';
import sequelize from '../config/database';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { User } from '../models/user.model';
import { AttachmentType, DeliverableApprovalState, Role, TaskActivityAction } from '../types';
import { BlockingDeliverableInfo } from '../utils/task-service-error';
import { TaskAuthorizationService } from './task-authorization.service';
import { changeAssignee, createActivityLog, findTaskStatusByName, getAssignedStatus, getUnderReviewStatus } from './task-activity.service';
import { canDecideDesignVersion } from './design-decision-rights';
import {
  RETURN_ALREADY,
  RETURN_CONTRIBUTOR_INACTIVE,
  RETURN_NOT_REVISABLE,
  RETURN_NO_CONTRIBUTOR,
  WITHDRAWN_NO_DECISION,
  WITHDRAW_PROJECT_CLOSED,
  withdrawalPlan,
} from './design-withdrawal-rules';
import { PROJECT_ARCHIVED_DECISIONS, PROJECT_ARCHIVED_LOCKED, PROJECT_COMPLETED_LOCKED } from './task-status-rules';
import {
  DraftAccess,
  canSeeDeliverable,
  canSeeVersion,
  isAssigneeDraft,
  isDraft,
  workingDraft,
} from './design-visibility';
import { DesignIntegration, integratorsFor } from './design-submission.service';
import { assertStillAssignee } from './assignment-guard';
import { ownContribution } from './contribution-access';
import { REVISE_AT_SOURCE } from './revision-rules';
import { FILE_EXPIRED_MESSAGE, expiredFileDates, markExpiredFiles } from './design-expiry';
import {
  isPrivateKey,
  privatePathOf,
  removePrivateFile,
  removeUnreferencedDesignFiles,
  savePrivateFile,
} from './design-storage';
import { TaskIntegration } from '../models/task-integration.model';
import type { TaskAccessContext } from './task-authorization.service';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskComment } from '../models/task-comment.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { driveIdOf, getStorageProvider, getOrganizationStorageProvider } from './storage.service';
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
    // Drafts and privately stored files never get a public address: only the signed-in download route, which checks
    // who is asking.
    if ((driveIdOf(j) || isDraft(j) || isPrivateKey(j.storageKey)) && taskId && j.deliverableId) {
      url = `/api/tasks/${taskId}/deliverables/${j.deliverableId}/versions/${j.id}/download`;
    } else if (isPrivateKey(j.storageKey)) {
      url = null;
    } else {
      const provider = getStorageProvider();
      url = j.storageKey && provider.getPublicUrl ? provider.getPublicUrl(j.storageKey) : null;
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
    submittedAt: j.submittedAt ?? null,
    decidedBy: j.decidedBy,
    decider: j.decider || null,
    decisionComment: j.decisionComment,
    decidedAt: j.decidedAt,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
}

function accessFor(ctx: TaskAccessContext, integration: DesignIntegration | null): DraftAccess {
  return {
    viewerId: ctx.userId,
    taskAssigneeId: ctx.task?.assigneeId ?? null,
    integratedBy: integration?.integratedBy ?? null,
    integratedVersionIds: integration?.versionIds,
  };
}

/**
 * One design as this viewer sees it. `latestVersion` is the newest version they may see: the working draft for its
 * author, the latest submitted version for reviewers. While it is a draft, `lastSubmittedVersion` carries what was
 * submitted before, with the reviewer's feedback.
 */
const NO_UNSUBMITTED_ACTIONS: UnsubmittedActions = {
  canDeleteEmpty: false,
  canUploadUnsubmitted: false,
  canSubmitUnsubmitted: false,
};

function toDeliverableJson(
  deliverable: TaskDeliverable,
  access: DraftAccess,
  flags: Map<string, DecisionFlags> = new Map(),
  actions: UnsubmittedActions = NO_UNSUBMITTED_ACTIONS,
): Record<string, unknown> {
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
    withdrawn: j.withdrawnAt != null,
    ...actions,
    // Who contributed, from the persisted submission records only: whoever made the first submitted version is the
    // original contributor; the latest submitted version's submitter is who submitted the current design. Reassigning
    // the task changes neither.
    attribution: attributionOf(j.versions || []),
    latestVersionNumber: latest ? latest.versionNumber : null,
    latestVersion: withDecisionFlags(toVersionJson(latest, j.taskId), latest ? flags.get(latest.id) : undefined),
    lastSubmittedVersion: toVersionJson(submitted, j.taskId),
    sortOrder: j.sortOrder,
    createdBy: j.createdBy,
    updatedBy: j.updatedBy,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
}

const versionsShownIn = (design: Record<string, unknown>) =>
  [design.latestVersion, design.lastSubmittedVersion] as Array<Record<string, unknown> | null>;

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
/**
 * Locks the task for a draft change. Outside a review any draft change may proceed. During a review only one change is
 * allowed: the task's assignee uploading a required design that was never submitted (recovery). That is decided here,
 * under the locks, from the locked task's assignee and the locked design, so it cannot be granted from stale data.
 * Task first, then the design: the same order as every other change.
 */
async function lockTaskForDrafting(
  organizationId: string,
  taskId: string,
  tx: Transaction,
  recovery?: { userId: number; deliverableId: string },
): Promise<Task> {
  const task = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
  if (!task) {
    throw new Error('Task not found');
  }
  if (!(await isInReview(organizationId, task))) {
    return task;
  }
  if (recovery && task.assigneeId === recovery.userId) {
    const design = await TaskDeliverable.findOne({
      where: { id: recovery.deliverableId, taskId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (design && isUnsubmittedRequired(design)) {
      return task;
    }
  }
  throw new Error(DESIGNS_LOCKED_IN_REVIEW);
}

/** Loaded when needed, so that the design service does not pull in the visibility rules on its own. */
async function hideClosedSources(
  userRole: Role,
  userId: number,
  organizationId: string,
  designs: Array<Record<string, unknown>>,
): Promise<void> {
  const { redactIntegrationSources } = await import('./task-visibility');
  await redactIntegrationSources(userRole, userId, organizationId, designs);
}

/** What each design's revision stands at, and whether this viewer may request one. Loaded when needed, as above. */
async function addRevisionState(
  ctx: TaskAccessContext,
  userRole: Role,
  userId: number,
  organizationId: string,
  rows: TaskDeliverable[],
  designs: Array<Record<string, unknown>>,
): Promise<void> {
  if (designs.length === 0) return;
  const { designRevisionStates } = await import('./task-revision.service');
  const states = await designRevisionStates(ctx, userRole, userId, organizationId, rows);
  for (const design of designs) Object.assign(design, states.get(design.id as string) ?? {});
  await addEffectiveStatus(organizationId, designs);
}

/**
 * The status each design presents now: `approvalStatus` stays its own latest decision, preserved as history; this
 * layers in the open revision round `addRevisionState` just attached, and the applicable higher-level review (a
 * subtask design integrated into its parent task), without changing any stored record. See design-status.ts.
 */
async function addEffectiveStatus(
  organizationId: string,
  designs: Array<Record<string, unknown>>,
): Promise<void> {
  const { effectiveApprovalStatus } = await import('./design-status');
  const { integratedCopyStatus } = await import('./task-integration.service');
  const candidateVersionIds = designs
    .filter((d) => d.approvalStatus === DeliverableApprovalState.APPROVED && !d.revisionRequest)
    .map((d) => (d.latestVersion as Record<string, unknown> | null)?.id)
    .filter((id): id is string => typeof id === 'string');
  const higherByVersion = await integratedCopyStatus(organizationId, candidateVersionIds);
  for (const design of designs) {
    const revisionRequest = design.revisionRequest as { decision: string | null } | null | undefined;
    const latestVersionId = (design.latestVersion as Record<string, unknown> | null)?.id as string | undefined;
    const higherStatus = latestVersionId !== undefined ? higherByVersion.get(latestVersionId) : undefined;
    design.effectiveApprovalStatus = effectiveApprovalStatus({
      ownStatus: (design.approvalStatus as DeliverableApprovalState | null) ?? null,
      revision: revisionRequest ? { decision: revisionRequest.decision } : null,
      higher: higherStatus !== undefined ? { exists: true, status: higherStatus } : null,
    });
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

  const flags = await latestDecisionFlags(ctx, userRole, userId, organizationId, rows);
  const designs = rows
    .map((row) => ({ row, access: accessFor(ctx, integrators.get(row.id) ?? null) }))
    .filter(({ row, access }) => canSeeDeliverable(row, (row as any).versions ?? [], access))
    .map(({ row, access }) => toDeliverableJson(row, access, flags, unsubmittedActionsFor(ctx, row, userId)));
  await addRevisionState(ctx, userRole, userId, organizationId, rows, designs);
  await markExpiredFiles(organizationId, designs.flatMap(versionsShownIn));
  await hideClosedSources(userRole, userId, organizationId, designs);
  return designs;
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
    return designForRevisionReader(ctx, userRole, userId, organizationId, taskId, deliverableId);
  }

  const { record, access } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
  const design = toDeliverableJson(record, access, await latestDecisionFlags(ctx, userRole, userId, organizationId, [record]), unsubmittedActionsFor(ctx, record, userId));
  await addRevisionState(ctx, userRole, userId, organizationId, [record], [design]);
  await markExpiredFiles(organizationId, versionsShownIn(design));
  await hideClosedSources(userRole, userId, organizationId, [design]);
  return design;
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
    const locked = await lockTaskForDrafting(organizationId, taskId, tx);
    assertStillAssignee(ctx, locked, (c) => taskAuthorization.canUpload(c));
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

  const canEdit = taskAuthorization.canEditTask(ctx);
  // Only the assignee may remove a design, and only one with no versions at all: an empty design is never a decision.
  if (!canEdit && !ctx.isAssignee) {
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
  if (!canEdit && (record.versions ?? []).length > 0) {
    throw new Error('Forbidden');
  }

  return sequelize.transaction(async (tx: Transaction) => {
    // Under the lock, the design is still empty (a draft uploaded meanwhile is not removed silently).
    await TaskDeliverable.findOne({ where: { id: deliverableId, taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
    const versionCount = await TaskDeliverableVersion.count({ where: { organizationId, deliverableId }, transaction: tx });
    if (!canEdit && versionCount > 0) {
      throw new Error('Forbidden');
    }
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
  }).then(() => removeUnreferencedDesignFiles(organizationId, (record as any).versions ?? []));
}

type DecisionFlags = {
  canDecide: boolean;
  canChangeDecision: boolean;
  canWithdraw: boolean;
  canRemove: boolean;
  canRevise: boolean;
  canReturn: boolean;
};
type AccessContext = Awaited<ReturnType<TaskAuthorizationService['resolve']>>;

/** What this viewer may do with the designs of one task. Worked out once per request, then applied per version. */
interface DecisionContext {
  isOwner: boolean;
  canApproveStage: boolean;
  inReviewRound: boolean;
  permitted: boolean;
  taskDone: boolean;
}

async function decisionContextFor(
  ctx: AccessContext,
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<DecisionContext> {
  const isOwner = userRole === Role.OWNER;
  const canApproveStage = taskAuthorization.canApproveStage(ctx, 'manager');
  const inReviewRound = await isInReview(organizationId, ctx.task);
  // Loaded when needed, as the visibility rules are. The decision routes refuse an explicit "Edit Approvals" removal.
  const permitted = canApproveStage
    ? await (await import('./approval-eligibility')).mayDecideApprovals(userId, organizationId)
    : false;
  const currentTaskStatus = ctx.task
    ? await TaskStatus.findOne({ where: { id: ctx.task.statusId, organizationId }, attributes: ['isCompleted'] })
    : null;
  return { isOwner, canApproveStage, inReviewRound, permitted, taskDone: currentTaskStatus?.isCompleted === true };
}

/**
 * The actions this viewer may take on one version. The decision, reopen and revision endpoints check the same rules again;
 * these flags only show the actions to the people who may use them.
 */
function decisionFlagsFor(
  dc: DecisionContext,
  ctx: AccessContext,
  userId: number,
  deliverable: TaskDeliverable,
  row: TaskDeliverableVersion,
  /** True when this design is an integrated copy of a subtask's design, viewed on the main task (not the subtask). */
  isIntegratedCopy = false,
): DecisionFlags {
  // A withdrawn design is not decided, revised or changed by anyone; its assignee may only replace it with a new version.
  const withdrawn = deliverable.withdrawnAt !== null;
  const isLatest = row.versionNumber === deliverable.latestVersionNumber;
  const open = !ctx.projectCompleted && !ctx.projectArchived && !dc.taskDone;
  const canDecide = !withdrawn && canDecideDesignVersion({
    requiresApproval: deliverable.requiresApproval,
    pending: row.approvalStatus === DeliverableApprovalState.PENDING_APPROVAL,
    latest: row.versionNumber === deliverable.latestVersionNumber,
    inReviewRound: dc.inReviewRound,
    canApproveStage: dc.canApproveStage && dc.permitted,
    isAssignee: ctx.isAssignee,
    isOwner: dc.isOwner,
    isUploader: row.uploadedBy === userId,
  });
  const mayActOnDecision =
    dc.canApproveStage &&
    dc.permitted &&
    row.versionNumber === deliverable.latestVersionNumber &&
    !(ctx.isAssignee && !dc.isOwner) &&
    !(row.uploadedBy === userId && !dc.isOwner);
  // A completed task can have its design changed only by the Owner, who reopens it with the design.
  const canChangeDecision =
    !withdrawn &&
    mayActOnDecision &&
    row.approvalStatus === DeliverableApprovalState.APPROVED &&
    (!dc.taskDone || dc.isOwner);
  // The assignee controls the submission: they may withdraw a design awaiting review, or remove a rejected or
  // changes-requested one. Approved designs are never removed directly (the decision is changed first).
  const canWithdraw =
    ctx.isAssignee &&
    open &&
    isLatest &&
    !withdrawn &&
    row.approvalStatus === DeliverableApprovalState.PENDING_APPROVAL;
  // The parent task's assignee revises a rejected or sent-back subtask design: upload, submit, return, remove. Viewed
  // on the subtask itself, this is the subtask's own rejected record; viewed on the main task, it is the integrated
  // copy's own record — what was actually rejected up there, which the subtask's own record never carries.
  const mayRevise = ctx.task?.parentTaskId
    ? taskAuthorization.mayReviseSubtaskDesign(ctx, row.approvalStatus)
    : isIntegratedCopy &&
      ctx.isAssignee &&
      !ctx.projectCompleted &&
      !ctx.projectArchived &&
      (row.approvalStatus === DeliverableApprovalState.REJECTED ||
        row.approvalStatus === DeliverableApprovalState.CHANGES_REQUESTED);
  const canRevise = mayRevise && isLatest && !withdrawn;
  const canReturn = canRevise;
  const canRemove =
    (ctx.isAssignee &&
      open &&
      isLatest &&
      !withdrawn &&
      (row.approvalStatus === DeliverableApprovalState.PENDING_APPROVAL ||
        row.approvalStatus === DeliverableApprovalState.APPROVED ||
        row.approvalStatus === DeliverableApprovalState.REJECTED ||
        row.approvalStatus === DeliverableApprovalState.CHANGES_REQUESTED)) ||
    canRevise;
  return { canDecide, canChangeDecision, canWithdraw, canRemove, canRevise, canReturn };
}

/** The flags of each design's latest version, keyed by version id, for the design list and the design detail. */
async function latestDecisionFlags(
  ctx: AccessContext,
  userRole: Role,
  userId: number,
  organizationId: string,
  deliverables: TaskDeliverable[],
): Promise<Map<string, DecisionFlags>> {
  const flags = new Map<string, DecisionFlags>();
  if (deliverables.length === 0) return flags;
  const dc = await decisionContextFor(ctx, userRole, userId, organizationId);
  // Whether each design is an integrated copy of a subtask's design, so a rejection of the copy itself (viewed on the
  // main task) is told apart from a rejection of the subtask's own record (viewed on the subtask).
  const integrators = ctx.task ? await integratorsFor(organizationId, ctx.task.id) : new Map<string, DesignIntegration>();
  const versions = await TaskDeliverableVersion.findAll({
    where: { organizationId, deliverableId: { [Op.in]: deliverables.map((d) => d.id) } },
  });
  for (const version of versions) {
    const deliverable = deliverables.find((d) => d.id === version.deliverableId);
    if (deliverable && version.versionNumber === deliverable.latestVersionNumber) {
      flags.set(version.id, decisionFlagsFor(dc, ctx, userId, deliverable, version, integrators.has(deliverable.id)));
    }
  }
  return flags;
}

/** A required design that has never been submitted, not withdrawn: the blocker a review waits for. */
export function isUnsubmittedRequired(d: { requiresApproval: boolean; latestVersionNumber: number | null; withdrawnAt: Date | null }): boolean {
  return d.requiresApproval && d.latestVersionNumber === null && d.withdrawnAt === null;
}

/** The required designs of this task that were never submitted and carry a draft of this person's own. */
export async function unsubmittedScope(
  organizationId: string,
  taskId: string,
  userId: number,
  tx: Transaction,
): Promise<string[]> {
  const deliverables = await TaskDeliverable.findAll({
    where: { organizationId, taskId },
    attributes: ['id', 'requiresApproval', 'latestVersionNumber', 'withdrawnAt'],
    transaction: tx,
    lock: tx.LOCK.UPDATE,
  });
  const candidates = deliverables.filter((d) => isUnsubmittedRequired(d)).map((d) => d.id);
  if (candidates.length === 0) return [];
  const mine = await TaskDeliverableVersion.findAll({
    where: {
      organizationId,
      deliverableId: { [Op.in]: candidates },
      approvalStatus: DeliverableApprovalState.DRAFT,
      uploadedBy: userId,
    },
    attributes: ['deliverableId'],
    transaction: tx,
  });
  const withMine = new Set(mine.map((v) => v.deliverableId));
  return candidates.filter((id) => withMine.has(id));
}

/** Actions the assignee may take on a design that has no submitted version. Server-decided; the card only shows them. */
export interface UnsubmittedActions {
  canDeleteEmpty: boolean;
  canUploadUnsubmitted: boolean;
  canSubmitUnsubmitted: boolean;
}

export function unsubmittedActionsFor(ctx: AccessContext, row: TaskDeliverable, userId: number): UnsubmittedActions {
  const open = !ctx.projectCompleted && !ctx.projectArchived;
  const versions = row.versions ?? [];
  const unsubmitted = ctx.isAssignee && open && isUnsubmittedRequired(row);
  return {
    canDeleteEmpty: ctx.isAssignee && open && versions.length === 0,
    canUploadUnsubmitted: unsubmitted,
    canSubmitUnsubmitted:
      unsubmitted && versions.some((v) => v.approvalStatus === DeliverableApprovalState.DRAFT && v.uploadedBy === userId),
  };
}

/** The submitters of a design's submitted versions, from the version records. Drafts carry no submission. */
type AttributedVersion = {
  versionNumber: number;
  submittedAt: unknown;
  submitter?: { name?: string | null } | null;
  uploader?: { name?: string | null } | null;
};

function attributionOf(versions: AttributedVersion[]): {
  originalContributor: string | null;
  latestSubmittedBy: string | null;
  latestContributor: string | null;
} {
  const submitted = versions
    .filter((v) => v.submittedAt != null)
    .sort((a, b) => Number(a.versionNumber) - Number(b.versionNumber));
  const first = submitted[0] ?? null;
  const latest = submitted[submitted.length - 1] ?? null;
  // Whoever made the version is its contributor, also when someone else submitted it (a subtask's design on its parent).
  const contributorOf = (v: AttributedVersion | null) => (v?.submitter ? (v.uploader?.name ?? v.submitter.name ?? null) : null);
  return {
    originalContributor: contributorOf(first),
    latestSubmittedBy: latest?.submitter?.name ?? null,
    latestContributor: contributorOf(latest),
  };
}

function withDecisionFlags(
  version: Record<string, unknown> | null,
  flags: DecisionFlags | undefined,
): Record<string, unknown> | null {
  return version && flags ? { ...version, ...flags } : version;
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
  const dc = await decisionContextFor(ctx, userRole, userId, organizationId);
  const versions: Array<Record<string, unknown>> = rows
    .filter((row) => canSeeVersion(row, access))
    .map((row) => ({
      ...(toVersionJson(row, taskId) as Record<string, unknown>),
      ...decisionFlagsFor(dc, ctx, userId, deliverable, row, access.integratedBy !== null),
    }));
  await markExpiredFiles(organizationId, versions);
  return versions;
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
  const version = toVersionJson(record, taskId) as Record<string, unknown>;
  await markExpiredFiles(organizationId, [version]);
  return version;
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
    const locked = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
    if (!locked) {
      throw new Error('Task not found');
    }
    assertStillAssignee(ctx, locked, (c) => taskAuthorization.canUpload(c));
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
    } else {
      // A removed integrated version can be added from the subtask again.
      await TaskIntegration.destroy({ where: { organizationId, id: draft.id }, transaction: tx });
    }
    return { storageKey: draft.storageKey, driveFileId: draft.driveFileId };
  });

  await removeUnreferencedDesignFiles(organizationId, [removed]);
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
    // The parent task's assignee may upload a corrected version of a rejected subtask design, and only that.
    const { record } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
    if (!taskAuthorization.mayReviseSubtaskDesign(ctx, record.approvalStatus)) {
      throw new Error('Forbidden');
    }
  }

  if (input.deliveryType !== undefined && input.deliveryType !== null && !isAttachmentType(input.deliveryType)) {
    throw new Error('Invalid delivery type');
  }

  // Checked before the file is stored; checked again under the task lock when the version is saved.
  const { access, record: target } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
  // During a review the assignee may still upload a required design that was never submitted: that is the blocker the
  // review waits for. Its draft is submitted in the review (submitForReview), not here.
  if ((await isInReview(organizationId, ctx.task)) && !(ctx.isAssignee && isUnsubmittedRequired(target))) {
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

  if (file) {
    deliveryType = input.deliveryType ? (input.deliveryType as AttachmentType) : AttachmentType.FILE;
    if (deliveryType === AttachmentType.LINK) {
      throw new Error('LINK versions require a URL instead of a file');
    }
    // Every upload is a draft, so the file goes to private storage only. Google Drive, when connected, receives a copy
    // after the design is submitted (design-drive-sync.service).
    storageKey = await savePrivateFile(file);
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
      const lockedTask = await lockTaskForDrafting(organizationId, taskId, tx, { userId, deliverableId });
      // A reassignment saved while the file was arriving ends this upload too.
      assertStillAssignee(ctx, lockedTask, (c) => taskAuthorization.canUpload(c));
      if (!taskAuthorization.canUpload(ctx) && !(await stillParentAssignee(organizationId, lockedTask.parentTaskId, userId, tx))) {
        throw new Error('Forbidden');
      }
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

      // A reviewed design that belongs to a subtask is corrected there — unless the caller is this main task's current
      // assignee, who is responsible for final delivery and may correct an integrated design directly on their own
      // task (a new version of the same design; its lineage, version numbers and earlier decisions are unchanged).
      const { designOrigins } = await import('./revision-ledger');
      const isMainAssigneeCorrectingIntegration = !lockedTask.parentTaskId && lockedTask.assigneeId === userId;
      if (
        !isMainAssigneeCorrectingIntegration &&
        (await designOrigins(organizationId, taskId, [deliverable], tx)).has(deliverable.id)
      ) {
        throw new Error(REVISE_AT_SOURCE);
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
          driveFileId: null,
        },
        { transaction: tx },
      );

      return {
        version,
        replaced: replaced.map((v) => ({ storageKey: v.storageKey, driveFileId: v.driveFileId })),
      };
    });

    await removeUnreferencedDesignFiles(organizationId, saved.replaced);
    const version = await loadVersion(organizationId, deliverableId, saved.version.id);
    return toVersionJson(version, taskId) as Record<string, unknown>;
  } catch (dbError) {
    if (storageKey) {
      await removePrivateFile(storageKey);
    }
    throw dbError;
  }
}

function assertDecisionAllowed(deliverable: TaskDeliverable, version: TaskDeliverableVersion): void {
  if (deliverable.withdrawnAt !== null) {
    throw new Error(WITHDRAWN_NO_DECISION);
  }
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
 * decision, when the task is not under review, or when the task no longer exists. A design its assignee removed counts
 * for nothing here, as in the approval gate. Progress is left unchanged, as in a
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
    where: { organizationId, taskId, requiresApproval: true, withdrawnAt: null, approvalStatus: DeliverableApprovalState.PENDING_APPROVAL },
    transaction: tx,
  });
  if (awaiting > 0) return;

  const blocking = await TaskDeliverable.findOne({
    where: {
      organizationId,
      taskId,
      requiresApproval: true,
      withdrawnAt: null,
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

  let designName: string | null = null;
  const { lockOpenProject } = await import('./project-lock');
  const saved = await sequelize.transaction(async (tx: Transaction) => {
    // The project first, so it cannot be completed or archived while the decision is being saved.
    await lockOpenProject(organizationId, ctx.task!.projectId, tx, { decision: true });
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
    designName = deliverable.name;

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

  // The obligations this design belonged to have changed: nothing waits on it any more.
  const { invalidateReviewObligations } = await import('./approval-obligations');
  invalidateReviewObligations(organizationId);
  // Told only once the decision is saved.
  void notifyDesignDecision(organizationId, taskId, userId, saved.uploadedBy, nextStatus, comment, designName);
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
  /** Optional approval remark, kept in the same decisionComment field a rejection or a request for changes uses. */
  comment: string | null = null,
): Promise<Record<string, unknown>> {
  return applyDecision(
    userRole,
    userId,
    organizationId,
    taskId,
    deliverableId,
    versionId,
    DeliverableApprovalState.APPROVED,
    comment,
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

export interface ReopenDecisionInput {
  /** Where the approved design goes: PENDING_APPROVAL, CHANGES_REQUESTED or REJECTED. */
  status: string;
  reason: string;
  /** The status the reviewer saw. A different current decision means the answer is stale. */
  expectedStatus: string;
  /** Confirmed by the reviewer when the design's task is completed and is reopened with it (Owner only). */
  reopenTask?: boolean;
}

/**
 * Changes an approved design's decision: back to Under Review, or to Needs changes or Rejected. The same authority, locks
 * and history as a decision. When the design's task is completed, the Owner may reopen the task in the same transaction,
 * using the same send-back as a completed task (task-review): if the design change fails, the task stays completed. The
 * earlier approval is kept in the activity log, and the reason is recorded with the new decision.
 */
export async function reopenVersionDecision(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
  input: ReopenDecisionInput,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  const { REOPEN_PROJECT_COMPLETED, REOPEN_PROJECT_ARCHIVED } = await import('./design-reopen-rules');
  // The closed-project reason is given only to people who may view the task (the same gate as reading it), so a
  // closed project's state is not disclosed to anyone else. Those people then get the reason rather than a bare Forbidden.
  if (!taskAuthorization.canViewTask(ctx)) throw new Error('Forbidden');
  if (ctx.projectCompleted) throw new Error(REOPEN_PROJECT_COMPLETED);
  if (ctx.projectArchived) throw new Error(REOPEN_PROJECT_ARCHIVED);
  const isOwnerDecision = userRole === Role.OWNER;
  if (!taskAuthorization.canApproveStage(ctx, 'manager') || (ctx.isAssignee && !isOwnerDecision)) {
    throw new Error('Forbidden');
  }
  const reason = (input.reason ?? '').trim();
  const { lockOpenProject } = await import('./project-lock');
  const { PROJECT_COMPLETED_LOCKED, PROJECT_ARCHIVED_LOCKED, PROJECT_ARCHIVED_DECISIONS } = await import('./task-status-rules');
  const { sendTaskBackInTransaction } = await import('./task-review.service');
  const { reopenRefusal } = await import('./design-reopen-rules');
  const target = input.status as DeliverableApprovalState;
  const toPending = target === DeliverableApprovalState.PENDING_APPROVAL;

  const outcome = await sequelize.transaction(async (tx: Transaction) => {
    // The project first. A completed or archived project takes no change: the reviewer is told to reopen it first.
    try {
      await lockOpenProject(organizationId, ctx.task!.projectId, tx, { decision: true });
    } catch (err) {
      if (err instanceof Error && err.message === PROJECT_COMPLETED_LOCKED) throw new Error(REOPEN_PROJECT_COMPLETED);
      if (
        err instanceof Error &&
        (err.message === PROJECT_ARCHIVED_LOCKED || err.message === PROJECT_ARCHIVED_DECISIONS)
      ) {
        throw new Error(REOPEN_PROJECT_ARCHIVED);
      }
      throw err;
    }
    const task = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
    if (!task) {
      throw new Error('Task not found');
    }
    const current = await TaskStatus.findOne({ where: { id: task.statusId, organizationId }, transaction: tx });
    const deliverable = await TaskDeliverable.findOne({
      where: { id: deliverableId, taskId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!deliverable) {
      throw new Error('Deliverable not found');
    }
    if (deliverable.withdrawnAt !== null) {
      throw new Error(WITHDRAWN_NO_DECISION);
    }
    const version = await TaskDeliverableVersion.findOne({
      where: { id: versionId, deliverableId, organizationId },
      transaction: tx,
    });
    if (!version) {
      throw new Error('Version not found');
    }
    // Nobody reverses a decision on a design they uploaded themselves, except the Owner.
    if (version.uploadedBy === userId && !isOwnerDecision) {
      throw new Error('Forbidden');
    }
    const taskCompleted = current?.isCompleted === true;
    const refusal = reopenRefusal({
      deliverableStatus: deliverable.approvalStatus,
      versionStatus: version.approvalStatus,
      expectedStatus: input.expectedStatus,
      target: input.status,
      reason,
      isLatest: version.versionNumber === deliverable.latestVersionNumber,
      taskCompleted,
      actorIsOwner: isOwnerDecision,
      reopenTaskConfirmed: input.reopenTask === true,
    });
    if (refusal) {
      throw new Error(refusal);
    }

    const taskWasInReview = await isInReview(organizationId, task);
    const previousStatus = version.approvalStatus;
    const designName = deliverable.name;
    const taskStatusBefore = task.statusId;
    const taskStatusNameBefore = current?.name ?? null;

    // A completed task is reopened first, in this transaction, by the same send-back the Owner uses on a completed task.
    if (taskCompleted) {
      await sendTaskBackInTransaction(tx, {
        organizationId,
        task,
        userId,
        reason,
        stage: 'owner',
        reopened: true,
        fromStatusId: taskStatusBefore,
        fromName: taskStatusNameBefore,
      });
    }

    await version.update(
      {
        approvalStatus: target,
        decidedBy: toPending ? null : userId,
        decisionComment: reason,
        decidedAt: toPending ? null : new Date(),
      },
      { transaction: tx },
    );
    await deliverable.update({ approvalStatus: target, updatedBy: userId }, { transaction: tx });

    const action = toPending
      ? TaskActivityAction.DELIVERABLE_SUBMITTED
      : target === DeliverableApprovalState.REJECTED
        ? TaskActivityAction.DELIVERABLE_REJECTED
        : TaskActivityAction.DELIVERABLE_CHANGES_REQUESTED;
    await createActivityLog(
      organizationId,
      taskId,
      userId,
      action,
      {
        deliverableId,
        versionId: version.id,
        versionNumber: version.versionNumber,
        decisionComment: reason,
        reopened: true,
        previousStatus,
        newStatus: target,
        taskReopened: taskCompleted,
      },
      tx,
    );
    // A design that now needs changes or is rejected sends its task back, as a first decision does (only while in review).
    if (!toPending && !taskCompleted) {
      await returnTaskForRevision(organizationId, taskId, userId, tx);
    }
    return {
      version,
      designName,
      taskReopened: taskCompleted,
      taskWasInReview,
      taskAssigneeId: task.assigneeId,
    };
  });

  const { invalidateReviewObligations } = await import('./approval-obligations');
  invalidateReviewObligations(organizationId);
  // Notices go out only after the commit. One notice per person: the task audience hears of a reopened task; the designer
  // hears of the design change unless they are already the task's assignee, who heard already.
  const { notifyTaskDecision, notifyReviewRequested } = await import('./task-notifications.service');
  if (outcome.taskReopened) {
    void notifyTaskDecision(organizationId, taskId, userId, 'REOPENED', reason);
  }
  if (toPending) {
    if (outcome.taskWasInReview && !outcome.taskReopened) {
      void notifyReviewRequested(organizationId, taskId, userId, { designs: 1, resubmitted: true });
    }
  } else if (outcome.version.uploadedBy !== outcome.taskAssigneeId) {
    void notifyDesignDecision(
      organizationId,
      taskId,
      userId,
      outcome.version.uploadedBy,
      target,
      reason,
      outcome.designName,
    );
  }
  const loaded = await loadVersion(organizationId, deliverableId, outcome.version.id);
  return toVersionJson(loaded, taskId) as Record<string, unknown>;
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
    where: { organizationId, taskId, requiresApproval: true, withdrawnAt: null },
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
        (v) => v.deliverableId === id && isAssigneeDraft(
            v,
            task?.assigneeId ?? null,
            integrators.get(id)?.integratedBy ?? null,
            integrators.get(id)?.versionIds,
          ),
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
        name: deliverable.name,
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

/**
 * The assignee removes a rejected or changes-requested design from the active submission, or withdraws a design awaiting
 * review. Logical only: versions, decisions, feedback, annotations, activity and files are kept, and linked revision
 * subtasks are left as they are. Authority is the task's current assignee (not the role). The task and design rows are
 * locked, and the status is read under the lock, so a decision made concurrently is never overwritten.
 */
export async function withdrawDesign(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  // The parent task's assignee is not thereby a viewer of the subtask: only the design-level revision rule applies.
  if (!ctx.isAssignee && !ctx.parentAssignee) {
    throw new Error('Forbidden');
  }
  if (ctx.projectCompleted || ctx.projectArchived) {
    throw new Error(WITHDRAW_PROJECT_CLOSED);
  }
  const { record: visible } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
  if (!ctx.isAssignee && !taskAuthorization.mayReviseSubtaskDesign(ctx, visible.approvalStatus)) {
    throw new Error('Forbidden');
  }

  const { lockOpenProject } = await import('./project-lock');
  await sequelize.transaction(async (tx: Transaction) => {
    // Lock order is the decision order everywhere: project, then task, then design.
    try {
      await lockOpenProject(organizationId, ctx.task!.projectId, tx, { decision: true });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message === PROJECT_COMPLETED_LOCKED ||
          err.message === PROJECT_ARCHIVED_LOCKED ||
          err.message === PROJECT_ARCHIVED_DECISIONS)
      ) {
        throw new Error(WITHDRAW_PROJECT_CLOSED);
      }
      throw err;
    }
    await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
    const deliverable = await TaskDeliverable.findOne({
      where: { id: deliverableId, taskId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!deliverable) {
      throw new Error('Deliverable not found');
    }
    const task = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx });
    const status = task ? await TaskStatus.findByPk(task.statusId, { attributes: ['isCompleted'], transaction: tx }) : null;
    const version = await TaskDeliverableVersion.findOne({
      where: { organizationId, deliverableId, versionNumber: deliverable.latestVersionNumber },
      transaction: tx,
    });
    // Read under the lock: the parent assignee may remove only a design that is still rejected or sent back.
    if (!ctx.isAssignee) {
      if (!(await stillParentAssignee(organizationId, ctx.task?.parentTaskId ?? null, userId, tx))) {
        throw new Error('Forbidden');
      }
      if (!taskAuthorization.mayReviseSubtaskDesign({ ...ctx, parentAssignee: true }, version ? version.approvalStatus : null)) {
        throw new Error('Forbidden');
      }
    }
    const plan = withdrawalPlan({
      status: version ? version.approvalStatus : null,
      alreadyWithdrawn: deliverable.withdrawnAt !== null,
      taskCompleted: status?.isCompleted === true,
    });
    if (!plan.ok) {
      throw new Error(plan.message);
    }
    const withdrawnVersionNumber = deliverable.latestVersionNumber;
    await deliverable.update(
      { withdrawnAt: new Date(), withdrawnBy: userId, withdrawnVersionNumber, updatedBy: userId },
      { transaction: tx },
    );
    await createActivityLog(
      organizationId,
      taskId,
      userId,
      TaskActivityAction.UPDATED,
      {
        type: 'DESIGN_WITHDRAWN',
        deliverableId,
        versionNumber: withdrawnVersionNumber,
        previousStatus: version ? version.approvalStatus : null,
        kind: plan.kind,
      },
      tx,
    );
  });

  // Obligations, counts and the sidebar change with the withdrawal: their cached values are cleared, as after a decision.
  const { invalidateReviewObligations } = await import('./approval-obligations');
  invalidateReviewObligations(organizationId);
  const { record, access } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
  return toDeliverableJson(record, access, await latestDecisionFlags(ctx, userRole, userId, organizationId, [record]));
}

/**
 * The designs of a subtask that the parent task's assignee may submit now: revisable designs carrying a draft they
 * uploaded. Nothing else on the subtask is in the scope, so other people's drafts are never published by this action.
 */
/**
 * Whether this person is, right now, the assignee of the parent of this subtask. Read in the caller's transaction when one
 * is given, so a reassignment made meanwhile is seen under the same lock as the change.
 */
async function stillParentAssignee(
  organizationId: string,
  parentTaskId: string | null,
  userId: number,
  tx?: Transaction,
): Promise<boolean> {
  if (!parentTaskId) return false;
  const parent = await Task.findOne({ where: { id: parentTaskId, organizationId }, attributes: ['assigneeId'], transaction: tx });
  return parent !== null && parent.assigneeId === userId;
}

export async function parentRevisionScope(
  ctx: AccessContext,
  organizationId: string,
  userId: number,
  taskId: string,
  tx?: Transaction,
): Promise<string[]> {
  if (!(await stillParentAssignee(organizationId, ctx.task?.parentTaskId ?? null, userId, tx))) return [];
  const parentCtx: AccessContext = { ...ctx, parentAssignee: true };
  // Under the caller's lock the designs are read as they are now: a decision made meanwhile is seen, not assumed.
  const deliverables = await TaskDeliverable.findAll({
    where: { organizationId, taskId, withdrawnAt: null },
    attributes: ['id', 'approvalStatus'],
    transaction: tx,
    lock: tx ? tx.LOCK.UPDATE : undefined,
  });
  const revisable = deliverables.filter((d) => taskAuthorization.mayReviseSubtaskDesign(parentCtx, d.approvalStatus));
  if (revisable.length === 0) return [];
  const mine = await TaskDeliverableVersion.findAll({
    where: {
      organizationId,
      deliverableId: { [Op.in]: revisable.map((d) => d.id) },
      approvalStatus: DeliverableApprovalState.DRAFT,
      uploadedBy: userId,
    },
    attributes: ['deliverableId'],
    transaction: tx,
  });
  const withMine = new Set(mine.map((v) => v.deliverableId));
  return revisable.filter((d) => withMine.has(d.id)).map((d) => d.id);
}

/** A rejected or sent-back design of a subtask, as the parent task's assignee reads it (the subtask itself stays closed). */
async function designForRevisionReader(
  ctx: AccessContext,
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<Record<string, unknown>> {
  const { record, access } = await loadVisibleDeliverable(ctx, taskId, deliverableId);
  if (!taskAuthorization.mayReviseSubtaskDesign(ctx, record.approvalStatus) || record.withdrawnAt !== null) {
    throw new Error('Forbidden');
  }
  const design = toDeliverableJson(record, access, await latestDecisionFlags(ctx, userRole, userId, organizationId, [record]));
  await markExpiredFiles(organizationId, versionsShownIn(design));
  return design;
}

export interface SubtaskRevisionItem {
  subtaskId: string;
  subtaskTitle: string;
  design: Record<string, unknown>;
}

/**
 * The eligible subtask designs under a task, for its assignee's Task Details page: the rejected or sent-back designs of
 * the subtasks whose parent this task is. Only the parent task's own assignee gets any; everyone else gets none.
 */
export async function listParentSubtaskRevisions(
  userRole: Role,
  userId: number,
  organizationId: string,
  parentTaskId: string,
): Promise<SubtaskRevisionItem[]> {
  const parentCtx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId: parentTaskId });
  if (!parentCtx.isAssignee) return [];
  const subtasks = await Task.findAll({
    where: { organizationId, parentTaskId },
    attributes: ['id', 'title'],
    order: [['createdAt', 'ASC']],
  });
  const items: SubtaskRevisionItem[] = [];
  for (const subtask of subtasks) {
    const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId: subtask.id });
    if (!ctx.parentAssignee) continue;
    const rows = await TaskDeliverable.findAll({
      where: { organizationId, taskId: subtask.id, withdrawnAt: null },
      include: DELIVERABLE_INCLUDE,
      order: [
        ['sortOrder', 'ASC'],
        ['createdAt', 'ASC'],
      ],
    });
    const integrators = await integratorsFor(organizationId, subtask.id);
    for (const row of rows) {
      if (!taskAuthorization.mayReviseSubtaskDesign(ctx, row.approvalStatus)) continue;
      const access = accessFor(ctx, integrators.get(row.id) ?? null);
      const flags = await latestDecisionFlags(ctx, userRole, userId, organizationId, [row]);
      items.push({ subtaskId: subtask.id, subtaskTitle: subtask.title, design: toDeliverableJson(row, access, flags) });
    }
  }
  await markExpiredFiles(organizationId, items.flatMap((item) => versionsShownIn(item.design)));
  return items;
}

/**
 * The parent task's assignee returns a rejected or sent-back subtask design to its original contributor, with the
 * reviewer's feedback. The subtask is reopened (assigned, status Assigned) and the contributor is notified. Nothing is
 * deleted: the submissions, decisions and completion history stay, and the contributor keeps the credit for them. A
 * completed subtask is not returned; a second return for the same round is refused. No subtask is created.
 */
export async function returnDesignToContributor(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  designId: string,
): Promise<Record<string, unknown>> {
  let ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  let subtaskId = taskId;
  let deliverableId = designId;
  // Called from the main task with an integrated copy: resolve to the subtask whose design it actually is, the same
  // way a revision request already does, so Return to Contributor also works directly from the parent task's page.
  // Eligibility is then judged by the copy's own status (what was actually rejected up there), not the subtask's own
  // record, which the parent-level decision never touches.
  let givenStatus: string | null = null;
  if (!ctx.task?.parentTaskId) {
    const { designOrigins } = await import('./revision-ledger');
    const givenDesign = await TaskDeliverable.findOne({ where: { id: designId, taskId, organizationId } });
    const origin = givenDesign ? (await designOrigins(organizationId, taskId, [givenDesign])).get(givenDesign.id) : undefined;
    if (origin && givenDesign) {
      // Approved integrations on an explicitly reopened parent use the same locked revision operation as reassignment.
      if (givenDesign.approvalStatus === DeliverableApprovalState.APPROVED) {
        if (!ctx.isAssignee) throw new Error('Forbidden');
        const { requestRevision } = await import('./task-revision.service');
        const first = await TaskDeliverableVersion.findOne({
          where: { organizationId, deliverableId: origin.deliverableId, submittedBy: { [Op.ne]: null } },
          order: [['versionNumber', 'ASC']],
        });
        if (!first?.submittedBy) throw new Error(RETURN_NO_CONTRIBUTOR);
        // Reuse eligibility checks even if the original contributor is still the assignee.
        const { assertAssigneeEligible } = await import('./task-subtask.service');
        await assertAssigneeEligible(organizationId, first.submittedBy, userId, userRole, { managesTask: false, projectId: ctx.task!.projectId });
        const result = await requestRevision(userRole, userId, organizationId, taskId, {
          deliverableId: designId, assigneeId: first.submittedBy,
        });
        return { subtaskId: result.taskId, deliverableId: origin.deliverableId, contributorId: result.assigneeId };
      }
      givenStatus = givenDesign.approvalStatus;
      subtaskId = origin.subtaskId;
      deliverableId = origin.deliverableId;
      ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId: subtaskId });
    }
  }
  // The parent task's assignee is not a viewer of the subtask: only the design-level revision rule applies.
  if (!ctx.parentAssignee) {
    throw new Error('Forbidden');
  }
  if (ctx.projectCompleted || ctx.projectArchived) {
    throw new Error(WITHDRAW_PROJECT_CLOSED);
  }
  const { record } = await loadVisibleDeliverable(ctx, subtaskId, deliverableId);
  const statusToCheck = givenStatus ?? record.approvalStatus;
  if (!taskAuthorization.mayReviseSubtaskDesign(ctx, statusToCheck)) {
    throw new Error(statusToCheck ? RETURN_NOT_REVISABLE : 'Forbidden');
  }

  const { lockOpenProject } = await import('./project-lock');
  const { PROJECT_COMPLETED_LOCKED, PROJECT_ARCHIVED_LOCKED, PROJECT_ARCHIVED_DECISIONS } = await import('./task-status-rules');
  const { notifySubtaskAssigned } = await import('./task-notifications.service');
  const contributorId = await sequelize.transaction(async (tx: Transaction) => {
    try {
      await lockOpenProject(organizationId, ctx.task!.projectId, tx, { decision: true });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message === PROJECT_COMPLETED_LOCKED ||
          err.message === PROJECT_ARCHIVED_LOCKED ||
          err.message === PROJECT_ARCHIVED_DECISIONS)
      ) {
        throw new Error(WITHDRAW_PROJECT_CLOSED);
      }
      throw err;
    }
    const subtask = await Task.findOne({ where: { id: subtaskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
    if (!subtask) {
      throw new Error('Task not found');
    }
    if (!(await stillParentAssignee(organizationId, subtask.parentTaskId, userId, tx))) {
      throw new Error('Forbidden');
    }
    const status = await TaskStatus.findByPk(subtask.statusId, { attributes: ['isCompleted'], transaction: tx });
    // A completed subtask is reopened by this transition; the completion events stay in the activity history.
    const reopened = status?.isCompleted === true;
    const deliverable = await TaskDeliverable.findOne({
      where: { id: deliverableId, taskId: subtaskId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!deliverable) {
      throw new Error('Deliverable not found');
    }
    const versions = await TaskDeliverableVersion.findAll({
      where: { organizationId, deliverableId },
      order: [['versionNumber', 'ASC']],
      transaction: tx,
    });
    const latest = versions.find((v) => v.versionNumber === deliverable.latestVersionNumber) ?? null;
    if (!latest) {
      throw new Error(RETURN_NOT_REVISABLE);
    }
    // Re-check under lock against the same status the pre-check used: the copy's own, when this came from the parent.
    let lockedStatusToCheck = latest.approvalStatus;
    if (givenStatus !== null) {
      const copyDesign = await TaskDeliverable.findOne({
        where: { id: designId, taskId, organizationId },
        transaction: tx,
        lock: tx.LOCK.UPDATE,
      });
      lockedStatusToCheck = copyDesign ? copyDesign.approvalStatus : null;
    }
    if (!taskAuthorization.mayReviseSubtaskDesign(ctx, lockedStatusToCheck)) {
      throw new Error(RETURN_NOT_REVISABLE);
    }
    // The contributor is the person who first submitted this design, from the submission record.
    const first = versions.find((v) => v.submittedAt !== null && v.submittedBy !== null) ?? null;
    if (!first || first.submittedBy === null) {
      throw new Error(RETURN_NO_CONTRIBUTOR);
    }
    const originalContributorId: number = first.submittedBy;
    const contributor = await User.findOne({
      where: { id: originalContributorId, organizationId, status: 'ACTIVE' },
      attributes: ['id'],
      transaction: tx,
    });
    if (!contributor) {
      throw new Error(RETURN_CONTRIBUTOR_INACTIVE);
    }
    // One return per round: refused when a return already came after the reviewer's decision.
    const logs = await TaskActivityLog.findAll({
      where: { organizationId, taskId: subtaskId },
      order: [['createdAt', 'DESC']],
      transaction: tx,
    });
    const alreadyReturned = logs.some(
      (l) =>
        l.details !== null &&
        'type' in l.details &&
        l.details.type === 'SUBTASK_RETURNED' &&
        'deliverableId' in l.details &&
        l.details.deliverableId === deliverableId &&
        latest.decidedAt !== null &&
        l.createdAt >= latest.decidedAt,
    );
    const { revisionEntries } = await import('./revision-ledger');
    const alreadyRequested = (await revisionEntries(organizationId, subtaskId, tx)).some(
      (e) => e.trigger === latest.id,
    );
    if (alreadyReturned || alreadyRequested) {
      throw new Error(RETURN_ALREADY);
    }

    const assigned = await getAssignedStatus(organizationId);
    const fromAssigneeId = subtask.assigneeId;
    await changeAssignee(subtask, originalContributorId, userId, tx);
    // Reopening a completed subtask starts a fresh work and approval cycle: its progress, left at 100 when it
    // completed, is reset. Returning a subtask that was never completed keeps whatever progress it already had.
    await subtask.update(
      { statusId: assigned.id, updatedBy: userId, progress: 0 },
      { transaction: tx },
    );
    await TaskComment.create(
      {
        organizationId,
        taskId: subtaskId,
        userId,
        comment: `Returned for revision (version ${latest.versionNumber}). Reviewer feedback: ${latest.decisionComment || 'none given'}`,
      },
      { transaction: tx },
    );
    await createActivityLog(
      organizationId,
      subtaskId,
      userId,
      TaskActivityAction.UPDATED,
      {
        type: 'SUBTASK_RETURNED',
        deliverableId,
        versionNumber: latest.versionNumber,
        contributorId: originalContributorId,
        fromAssigneeId,
        trigger: latest.id,
        decision: latest.approvalStatus,
        feedback: latest.decisionComment,
        reopened,
      },
      tx,
    );
    return originalContributorId;
  });

  const { invalidateReviewObligations } = await import('./approval-obligations');
  invalidateReviewObligations(organizationId);
  void notifySubtaskAssigned(organizationId, subtaskId, contributorId, userId);
  return { subtaskId, deliverableId, contributorId };
}

export interface RequiredDesignGate {
  requiredCount: number;
  approvedCount: number;
  /** Required designs without an approved latest version. */
  blockingCount: number;
  /** Blocking designs whose latest version is awaiting a decision that this viewer may make. */
  awaitingMyReviewCount: number;
  /** Blocking designs whose latest version was rejected or needs changes. */
  revisionRequiredCount: number;
  /** True when every required design is approved: the only state in which task-level review actions are offered. */
  satisfied: boolean;
  /** Every design that was required has been withdrawn by the assignee, and none is active. The reviewer still decides. */
  allRequiredWithdrawn: boolean;
  /** Each design that blocks approval, with the exact reason. Empty when nothing blocks. */
  blockingDesigns: BlockingDesignSummary[];
}

export type DesignBlockReason =
  | 'NOT_SUBMITTED'
  | 'AWAITING_MY_DECISION'
  | 'AWAITING_OTHER_DECISION'
  | 'PENDING_OUTSIDE_REVIEW'
  | 'REVISION_REQUIRED';

export interface BlockingDesignSummary {
  name: string;
  reason: DesignBlockReason;
}

/** The gate summary for a task, as this viewer sees it. The approve and reject routes enforce the same gate. */
export async function requiredDesignGateFor(
  ctx: AccessContext,
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<RequiredDesignGate> {
  const state = await getRequiredDeliverableApprovalState(organizationId, taskId);
  let awaitingMyReviewCount = 0;
  let revisionRequiredCount = 0;
  const reasonByDesign = new Map<string, DesignBlockReason>();
  const blockingIds = state.blockingDeliverables.map((b) => b.id);
  if (blockingIds.length > 0) {
    const inReview = await isInReview(organizationId, ctx.task);
    const deliverables = await TaskDeliverable.findAll({ where: { organizationId, id: { [Op.in]: blockingIds } } });
    const flags = await latestDecisionFlags(ctx, userRole, userId, organizationId, deliverables);
    const versions = await TaskDeliverableVersion.findAll({
      where: { organizationId, deliverableId: { [Op.in]: blockingIds } },
    });
    for (const version of versions) {
      const deliverable = deliverables.find((d) => d.id === version.deliverableId);
      if (!deliverable || version.versionNumber !== deliverable.latestVersionNumber) continue;
      if (version.approvalStatus === DeliverableApprovalState.PENDING_APPROVAL) {
        // Pending outside an active review round: nobody may decide it, so the reason is named, not left vague.
        if (!inReview) {
          reasonByDesign.set(version.deliverableId, 'PENDING_OUTSIDE_REVIEW');
        } else if (flags.get(version.id)?.canDecide) {
          awaitingMyReviewCount += 1;
          reasonByDesign.set(version.deliverableId, 'AWAITING_MY_DECISION');
        } else {
          reasonByDesign.set(version.deliverableId, 'AWAITING_OTHER_DECISION');
        }
      } else if (
        version.approvalStatus === DeliverableApprovalState.REJECTED ||
        version.approvalStatus === DeliverableApprovalState.CHANGES_REQUESTED
      ) {
        revisionRequiredCount += 1;
        reasonByDesign.set(version.deliverableId, 'REVISION_REQUIRED');
      }
    }
  }
  // Every blocking design, with its exact reason. An unsubmitted design's name is not disclosed (see the gate).
  const blockingDesigns: BlockingDesignSummary[] = state.blockingDeliverables.map((b) => ({
    name: b.name,
    reason: reasonByDesign.get(b.id) ?? (b.approvalStatus === null ? 'NOT_SUBMITTED' : 'AWAITING_OTHER_DECISION'),
  }));
  const withdrawnRequiredCount = await TaskDeliverable.count({
    where: { organizationId, taskId, requiresApproval: true, withdrawnAt: { [Op.ne]: null } },
  });
  return {
    requiredCount: state.requiredCount,
    approvedCount: state.approvedCount,
    blockingCount: state.blockingDeliverables.length,
    awaitingMyReviewCount,
    revisionRequiredCount,
    satisfied: state.canApprove,
    allRequiredWithdrawn: state.requiredCount === 0 && withdrawnRequiredCount > 0,
    blockingDesigns,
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

  // A former assignee keeps the files of the versions they made themselves.
  const record = taskAuthorization.canViewTask(ctx)
    ? await loadVisibleVersion(ctx, taskId, deliverableId, versionId)
    : await ownContribution(ctx, taskId, deliverableId, versionId);
  if (!record) {
    throw new Error('Forbidden');
  }
  if ((await expiredFileDates(organizationId, [record.id])).has(record.id)) {
    throw new Error(FILE_EXPIRED_MESSAGE);
  }

  const driveId = driveIdOf(record);
  if (driveId) {
    const provider = await getOrganizationStorageProvider(organizationId);
    if (provider instanceof GoogleDriveStorageProvider) {
      return provider.getFileStream(driveId);
    }
  }

  // Private files are served from private storage whether or not the organization uses Google Drive.
  if (isPrivateKey(record.storageKey)) {
    return { filePath: privatePathOf(record.storageKey as string) };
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
