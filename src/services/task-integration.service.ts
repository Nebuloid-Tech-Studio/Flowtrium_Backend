import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { TaskIntegration } from '../models/task-integration.model';
import { DeliverableApprovalState, Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { findTaskStatusByName } from './task-activity.service';
import { DESIGNS_LOCKED_IN_REVIEW } from './task-deliverable.service';
import { removeUnreferencedDesignFiles } from './design-storage';
import { notifyDesignCopied } from './task-notifications.service';

const taskAuthorization = new TaskAuthorizationService();

/**
 * Who may integrate a subtask's design into its parent task: the parent task's assignee (who handed
 * the subtask out), the project manager, and the Owner. The subtask's own assignee never may, and
 * neither may co-managers or anyone else.
 */
export async function canIntegrateSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  subtaskId: string,
): Promise<boolean> {
  const subtask = await Task.findOne({
    where: { id: subtaskId, organizationId },
    attributes: ['id', 'parentTaskId', 'assigneeId'],
  });
  if (!subtask?.parentTaskId) return false;
  if (userRole === Role.OWNER || userRole === Role.ADMIN) return true;

  const parent = await Task.findOne({
    where: { id: subtask.parentTaskId, organizationId },
    attributes: ['id', 'assigneeId', 'projectId'],
  });
  if (!parent) return false;
  // Before the next rule: the parent's assignee may have made the revision themselves. It still needed someone's approval.
  if (parent.assigneeId === userId) return true;
  if (subtask.assigneeId === userId) return false;

  const project = await Project.findOne({
    where: { id: parent.projectId, organizationId },
    attributes: ['id', 'managerId'],
  });
  return project?.managerId === userId;
}

/**
 * Adds an approved version of a subtask's design to its parent task, as a draft: reviewers see it once the parent task is
 * submitted. The first version creates the design's review record on the parent; a corrected version is added to that same
 * record. See canIntegrateSubtask for who may.
 */
export async function integrateSubtaskDesign(
  userRole: Role,
  userId: number,
  organizationId: string,
  subtaskId: string,
  deliverableId: string,
  versionId: string,
): Promise<{ deliverableId: string; parentTaskId: string }> {
  const subCtx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId: subtaskId });
  if (!taskAuthorization.canViewTask(subCtx) || !subCtx.task) {
    throw new Error('Forbidden');
  }
  const subtask = subCtx.task;
  if (!subtask.parentTaskId) {
    throw new Error('Only a subtask design can be integrated into its parent task');
  }
  const parentId = subtask.parentTaskId;

  if (!(await canIntegrateSubtask(userRole, userId, organizationId, subtaskId))) {
    throw new Error('Forbidden');
  }

  const parentCtx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId: parentId });
  if (parentCtx.projectCompleted) {
    throw new Error('This project is completed, so its tasks are locked');
  }

  const deliverable = await TaskDeliverable.findOne({
    where: { id: deliverableId, taskId: subtaskId, organizationId },
  });
  if (!deliverable) throw new Error('Deliverable not found');

  const version = await TaskDeliverableVersion.findOne({
    where: { id: versionId, deliverableId, organizationId },
  });
  if (!version) throw new Error('Version not found');

  if (version.versionNumber !== deliverable.latestVersionNumber) {
    throw new Error('Only the latest version of a design can be integrated');
  }
  const approved =
    version.approvalStatus === DeliverableApprovalState.APPROVED ||
    (version.approvalStatus === null && !deliverable.requiresApproval);
  if (!approved) {
    throw new Error('Approve this design before integrating it into the task');
  }

  const integrated = await sequelize.transaction(async (tx: Transaction) => {
    // The parent is locked like any upload, and is frozen while it is under review.
    const lockedParent = await Task.findOne({
      where: { id: parentId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    const underReview = await findTaskStatusByName(organizationId, 'Under Review');
    if (lockedParent && underReview && lockedParent.statusId === underReview.id) {
      throw new Error(DESIGNS_LOCKED_IN_REVIEW);
    }
    // Checked under the lock, so two requests arriving together add the version once.
    const existing = await TaskIntegration.findOne({
      where: { organizationId, parentTaskId: parentId, sourceVersionId: version.id },
      transaction: tx,
    });
    if (existing) {
      throw new Error('This design is already integrated into the task');
    }

    // Read again under a lock: a copy to Google Drive may have just moved the file.
    const source = await TaskDeliverableVersion.findOne({
      where: { id: version.id, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!source) throw new Error('Version not found');

    // A design has one place in the parent. A corrected version joins the versions already reviewed there, so the parent
    // keeps the same design with its decisions, and the new version is decided again.
    const record = await parentRecordOf(organizationId, parentId, subtaskId, deliverableId, tx);
    const design = record ?? (await createParentRecord());
    const replaced = record ? await removeUnsubmittedIntegration(organizationId, record, tx) : [];
    const highest = (await TaskDeliverableVersion.max('versionNumber', {
      where: { organizationId, deliverableId: design.id },
      transaction: tx,
    })) as number | null;

    // The file itself is shared, not duplicated. Deleting either design leaves the other's file alone.
    const added = await TaskDeliverableVersion.create(
      {
        organizationId,
        deliverableId: design.id,
        // The same number as on the subtask, so both pages speak of the same version.
        versionNumber: Math.max(source.versionNumber, (highest ?? 0) + 1),
        deliveryType: source.deliveryType,
        originalName: source.originalName,
        fileName: source.fileName,
        storageKey: source.storageKey,
        mimeType: source.mimeType,
        fileSize: source.fileSize,
        url: source.url,
        approvalStatus: DeliverableApprovalState.DRAFT,
        submittedBy: null,
        submittedAt: null,
        // Keep the original designer as uploader, so nobody reviews a design they uploaded themselves.
        uploadedBy: source.uploadedBy,
        driveFileId: source.driveFileId,
      },
      { transaction: tx },
    );

    await TaskIntegration.create(
      {
        // The same id as the version it created: this is how a parent version is traced to the subtask's.
        id: added.id,
        organizationId,
        parentTaskId: parentId,
        subtaskId,
        sourceVersionId: version.id,
        deliverableId: design.id,
        integratedBy: userId,
      },
      { transaction: tx },
    );

    return { deliverableId: design.id, parentTaskId: parentId, replaced };

    async function createParentRecord(): Promise<TaskDeliverable> {
      const max = (await TaskDeliverable.max('sortOrder', {
        where: { organizationId, taskId: parentId },
        transaction: tx,
      })) as number | null;
      return TaskDeliverable.create(
        {
          organizationId,
          taskId: parentId,
          name: deliverable!.name,
          description: `Integrated from subtask "${subtask.title}"`,
          // It goes through the parent's review like any design: the manager or Owner approves it there.
          requiresApproval: true,
          approvalStatus: null,
          latestVersionNumber: null,
          sortOrder: (max ?? -1) + 1,
          createdBy: userId,
        },
        { transaction: tx },
      );
    }
  });
  await removeUnreferencedDesignFiles(organizationId, integrated.replaced);
  // Sent only once the copy is saved.
  void notifyDesignCopied(organizationId, subtaskId, parentId, userId, version.uploadedBy);
  return { deliverableId: integrated.deliverableId, parentTaskId: integrated.parentTaskId };
}

/** The parent's design that already stands for this subtask design, newest first when older records made several. */
async function parentRecordOf(
  organizationId: string,
  parentTaskId: string,
  subtaskId: string,
  sourceDeliverableId: string,
  tx: Transaction,
): Promise<TaskDeliverable | null> {
  const sourceVersions = await TaskDeliverableVersion.findAll({
    where: { organizationId, deliverableId: sourceDeliverableId },
    attributes: ['id'],
    transaction: tx,
  });
  const links = await TaskIntegration.findAll({
    where: { organizationId, parentTaskId, subtaskId, sourceVersionId: { [Op.in]: sourceVersions.map((v) => v.id) } },
    order: [['createdAt', 'DESC']],
    transaction: tx,
  });
  for (const link of links) {
    const design = await TaskDeliverable.findOne({
      where: { id: link.deliverableId, taskId: parentTaskId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (design) return design;
  }
  return null;
}

/**
 * The higher-level copy each of these subtask versions was integrated into, keyed by the subtask version's id. A row of
 * task_integrations takes the id of the parent version it created, so that version's own current decision is this
 * version's applicable higher-level review. Absent from the map: never integrated, so no higher level applies.
 */
export async function integratedCopyStatus(
  organizationId: string,
  sourceVersionIds: string[],
): Promise<Map<string, DeliverableApprovalState | null>> {
  const byVersion = new Map<string, DeliverableApprovalState | null>();
  if (sourceVersionIds.length === 0) return byVersion;
  const links = await TaskIntegration.findAll({
    where: { organizationId, sourceVersionId: { [Op.in]: sourceVersionIds } },
    attributes: ['id', 'sourceVersionId'],
  });
  if (links.length === 0) return byVersion;
  const copies = await TaskDeliverableVersion.findAll({
    where: { organizationId, id: { [Op.in]: links.map((l) => l.id) } },
    attributes: ['id', 'approvalStatus'],
  });
  const statusById = new Map(copies.map((c) => [c.id, c.approvalStatus]));
  for (const link of links) byVersion.set(link.sourceVersionId, statusById.get(link.id) ?? null);
  return byVersion;
}

/** A version integrated earlier and never submitted gives way to the newer one. Anyone's own upload is left alone. */
async function removeUnsubmittedIntegration(
  organizationId: string,
  design: TaskDeliverable,
  tx: Transaction,
): Promise<Array<{ storageKey: string | null; driveFileId: string | null }>> {
  const drafts = await TaskDeliverableVersion.findAll({
    where: { organizationId, deliverableId: design.id, approvalStatus: DeliverableApprovalState.DRAFT },
    transaction: tx,
  });
  const links = await TaskIntegration.findAll({ where: { organizationId, deliverableId: design.id }, transaction: tx });
  const unsubmitted = drafts.filter((d) => links.some((l) => l.id === d.id) || d.versionNumber === 1);
  for (const draft of unsubmitted) {
    const link = links.find((l) => l.id === draft.id) ?? links[0];
    if (link) await TaskIntegration.destroy({ where: { id: link.id, organizationId }, transaction: tx });
    await draft.destroy({ transaction: tx });
  }
  return unsubmitted.map((d) => ({ storageKey: d.storageKey, driveFileId: d.driveFileId }));
}
