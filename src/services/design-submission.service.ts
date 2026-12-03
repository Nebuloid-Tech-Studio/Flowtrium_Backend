/**
 * Publishing design drafts. Submitting a task or subtask for review is the only way a draft becomes visible to
 * reviewers; this runs inside that submission's transaction, so the designs and the task's status change together.
 */
import { Op, Transaction } from 'sequelize';
import { Task } from '../models/task.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { TaskIntegration } from '../models/task-integration.model';
import { DeliverableApprovalState, TaskActivityAction } from '../types';
import { createActivityLog } from './task-activity.service';
import { isAssigneeDraft, workingDraft } from './design-visibility';

export const UNSUBMITTED_ASSIGNEE_DESIGNS =
  'The assignee has designs that are not submitted yet. Ask them to submit this task for review.';

/** Who integrated a design from a subtask (most recently), and which of its versions came from there. */
export interface DesignIntegration {
  integratedBy: number;
  versionIds: ReadonlySet<string>;
}

/** Designs of a task that were integrated from a subtask, by deliverable id. */
export async function integratorsFor(
  organizationId: string,
  taskId: string,
  transaction?: Transaction,
): Promise<Map<string, DesignIntegration>> {
  const rows = await TaskIntegration.findAll({
    where: { organizationId, parentTaskId: taskId },
    attributes: ['id', 'deliverableId', 'integratedBy'],
    order: [['createdAt', 'ASC']],
    transaction,
  });
  const byDesign = new Map<string, DesignIntegration>();
  for (const row of rows) {
    const earlier = byDesign.get(row.deliverableId);
    byDesign.set(row.deliverableId, {
      integratedBy: row.integratedBy,
      // A row has the id of the version it created (task-integration.service).
      versionIds: new Set([...(earlier?.versionIds ?? []), row.id]),
    });
  }
  return byDesign;
}

export interface PublishedDesign {
  deliverableId: string;
  versionId: string;
  versionNumber: number;
}

/**
 * Publishes the submitter's working drafts on this task. Approved and other submitted versions are left as they are.
 * The caller must hold the task row lock, so uploads and a second submission wait for this one.
 *
 * Someone other than the assignee cannot submit while the assignee still has unsubmitted designs: publishing them would
 * expose private work, and submitting without them would freeze the task before the assignee could send them.
 */
export async function publishDrafts(
  organizationId: string,
  task: Task,
  submitterId: number,
  tx: Transaction,
  /** When given, only these designs are published; every other draft on the task is left exactly as it is. */
  scope?: string[],
): Promise<PublishedDesign[]> {
  const deliverables = await TaskDeliverable.findAll({
    where: { organizationId, taskId: task.id },
    transaction: tx,
    lock: tx.LOCK.UPDATE,
  });
  if (deliverables.length === 0) return [];

  const drafts = await TaskDeliverableVersion.findAll({
    where: {
      organizationId,
      deliverableId: { [Op.in]: deliverables.map((d) => d.id) },
      approvalStatus: DeliverableApprovalState.DRAFT,
    },
    transaction: tx,
  });
  const integrators = await integratorsFor(organizationId, task.id, tx);

  const planned: Array<{ deliverable: TaskDeliverable; version: TaskDeliverableVersion }> = [];
  for (const deliverable of deliverables) {
    if (scope && !scope.includes(deliverable.id)) continue;
    const own = drafts.filter((v) => v.deliverableId === deliverable.id);
    const integration = integrators.get(deliverable.id) ?? null;
    const integratedBy = integration?.integratedBy ?? null;
    const mine = workingDraft(own, deliverable.latestVersionNumber, {
      viewerId: submitterId,
      taskAssigneeId: task.assigneeId,
      integratedBy,
      integratedVersionIds: integration?.versionIds,
    });
    if (mine) {
      // A draft someone else left unsubmitted (a former assignee, usually) must not cost the submission its place in the
      // sequence. It keeps its file, private to its author, outside the numbered versions.
      if (!integration?.versionIds.has(mine.id)) {
        const next = (deliverable.latestVersionNumber ?? 0) + 1;
        const abandoned = own.filter(
          (v) => v.id !== mine.id && v.versionNumber >= next && v.versionNumber < mine.versionNumber,
        );
        if (abandoned.length > 0) {
          let outside = Math.min(0, ...own.map((v) => v.versionNumber));
          for (const draft of abandoned) {
            outside -= 1;
            await draft.update({ versionNumber: outside }, { transaction: tx });
          }
          await mine.update({ versionNumber: mine.versionNumber - abandoned.length }, { transaction: tx });
        }
      }
      planned.push({ deliverable, version: mine });
      continue;
    }
    const leftBehind = own.some(
      (v) =>
        v.versionNumber > (deliverable.latestVersionNumber ?? 0) &&
        isAssigneeDraft(v, task.assigneeId, integratedBy, integration?.versionIds),
    );
    if (leftBehind && submitterId !== task.assigneeId) {
      throw new Error(UNSUBMITTED_ASSIGNEE_DESIGNS);
    }
  }

  const published: PublishedDesign[] = [];
  const submittedAt = new Date();
  for (const { deliverable, version } of planned) {
    const approvalStatus = deliverable.requiresApproval ? DeliverableApprovalState.PENDING_APPROVAL : null;
    const uploadedAt = version.createdAt;
    await version.update({ approvalStatus, submittedBy: submitterId, submittedAt }, { transaction: tx });
    await deliverable.update(
      {
        latestVersionNumber: version.versionNumber,
        approvalStatus,
        updatedBy: submitterId,
        withdrawnAt: null,
        withdrawnBy: null,
        withdrawnVersionNumber: null,
      },
      { transaction: tx },
    );
    const details = { deliverableId: deliverable.id, versionId: version.id, versionNumber: version.versionNumber };
    // The design first appears in the task's history now: drafts are never logged.
    await createActivityLog(
      organizationId,
      task.id,
      submitterId,
      TaskActivityAction.DELIVERABLE_UPLOADED,
      {
        ...details,
        originalName: version.originalName,
        deliveryType: version.deliveryType,
        uploadedAt,
        uploadedBy: version.uploadedBy,
      },
      tx,
    );
    if (deliverable.requiresApproval) {
      await createActivityLog(
        organizationId,
        task.id,
        submitterId,
        TaskActivityAction.DELIVERABLE_SUBMITTED,
        details,
        tx,
      );
    }
    published.push(details);
  }
  return published;
}
