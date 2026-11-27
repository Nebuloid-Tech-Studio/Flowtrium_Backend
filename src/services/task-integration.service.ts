import { Transaction } from 'sequelize';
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
  if (subtask.assigneeId === userId && userRole !== Role.OWNER) return false;

  if (userRole === Role.OWNER || userRole === Role.ADMIN) return true;

  const parent = await Task.findOne({
    where: { id: subtask.parentTaskId, organizationId },
    attributes: ['id', 'assigneeId', 'projectId'],
  });
  if (!parent) return false;
  if (parent.assigneeId === userId) return true;

  const project = await Project.findOne({
    where: { id: parent.projectId, organizationId },
    attributes: ['id', 'managerId'],
  });
  return project?.managerId === userId;
}

/**
 * Copies an approved design from a subtask into its parent task. The copy is a draft on the parent, like any new
 * design: reviewers see it once the parent task is submitted. See canIntegrateSubtask for who may.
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

  const existing = await TaskIntegration.findOne({
    where: { organizationId, parentTaskId: parentId, sourceVersionId: version.id },
  });
  if (existing) {
    throw new Error('This design is already integrated into the task');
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

    // Read again under a lock: a copy to Google Drive may have just moved the file.
    const source = await TaskDeliverableVersion.findOne({
      where: { id: version.id, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!source) throw new Error('Version not found');

    const max = (await TaskDeliverable.max('sortOrder', {
      where: { organizationId, taskId: parentId },
      transaction: tx,
    })) as number | null;

    const copy = await TaskDeliverable.create(
      {
        organizationId,
        taskId: parentId,
        name: deliverable.name,
        description: `Integrated from subtask "${subtask.title}"`,
        // The copy goes through the parent's review like any design: the manager approves it there.
        requiresApproval: true,
        approvalStatus: null,
        latestVersionNumber: null,
        sortOrder: (max ?? -1) + 1,
        createdBy: userId,
      },
      { transaction: tx },
    );

    // The file itself is shared, not duplicated. Deleting either design leaves the other's file alone.
    await TaskDeliverableVersion.create(
      {
        organizationId,
        deliverableId: copy.id,
        versionNumber: 1,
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
        organizationId,
        parentTaskId: parentId,
        subtaskId,
        sourceVersionId: version.id,
        deliverableId: copy.id,
        integratedBy: userId,
      },
      { transaction: tx },
    );

    return { deliverableId: copy.id, parentTaskId: parentId };
  });
  // Sent only once the copy is saved.
  void notifyDesignCopied(organizationId, subtaskId, parentId, userId, version.uploadedBy);
  return integrated;
}
