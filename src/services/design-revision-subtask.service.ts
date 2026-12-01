/**
 * A revision subtask answers a design that was rejected or needs changes. It is a genuine subtask of the design's task,
 * created by the existing subtask service (its permissions, deadline rule, assignee rule and notification all apply), and
 * linked to the design version it answers. Finishing the subtask never approves the design.
 */
import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { DesignRevisionSubtask } from '../models/design-revision-subtask.model';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { createSubtask } from './task-subtask.service';
import { mayOpenSubtask, subtaskScope } from './task-visibility';
import {
  REVISION_OPEN,
  REVISION_RESERVATION_STALE_MS,
  REVISION_TITLE_REQUIRED,
  revisionSourceRefusal,
} from './design-reopen-rules';

const taskAuthorization = new TaskAuthorizationService();

export interface RevisionSubtaskInput {
  versionId: string;
  title: string;
  description?: string | null;
  assigneeId?: number | null;
  priority?: string;
  deadline?: string | null;
}

/** Who may ask for a revision: the same people who may decide the design (assigner, project manager, Owner). */
function assertMayAnswerDesign(ctx: Awaited<ReturnType<TaskAuthorizationService['resolve']>>, userRole: Role): void {
  const isOwner = userRole === Role.OWNER;
  if (!taskAuthorization.canApproveStage(ctx, 'manager') || (ctx.isAssignee && !isOwner)) {
    throw new Error('Forbidden');
  }
}

/**
 * Creates the revision subtask for a rejected or changes-requested design version. One per version: a request that
 * repeats, races or retries finds the reservation and is refused rather than creating a second subtask.
 */
export async function createRevisionSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  input: RevisionSubtaskInput,
): Promise<{ subtaskId: string; title: string; versionId: string }> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  assertMayAnswerDesign(ctx, userRole);
  const title = (input.title ?? '').trim();
  if (!title) {
    throw new Error(REVISION_TITLE_REQUIRED);
  }

  const deliverable = await TaskDeliverable.findOne({ where: { id: deliverableId, taskId, organizationId } });
  if (!deliverable) {
    throw new Error('Deliverable not found');
  }
  const version = await TaskDeliverableVersion.findOne({
    where: { id: input.versionId, deliverableId, organizationId },
  });
  if (!version) {
    throw new Error('Version not found');
  }
  const refusal = revisionSourceRefusal({
    deliverableStatus: deliverable.approvalStatus,
    versionStatus: version.approvalStatus,
    isLatest: version.versionNumber === deliverable.latestVersionNumber,
  });
  if (refusal) {
    throw new Error(refusal);
  }

  // Reserve this feedback round first. The unique index on (design, version) is the final guard; the lock on the design
  // serialises requests that arrive together so the second one sees the first one's reservation.
  const reservation = await sequelize.transaction(async (tx: Transaction) => {
    await TaskDeliverable.findOne({ where: { id: deliverableId }, transaction: tx, lock: tx.LOCK.UPDATE });
    const existing = await DesignRevisionSubtask.findOne({
      where: { deliverableId, versionId: version.id },
      transaction: tx,
    });
    if (existing) {
      const fresh = Date.now() - new Date(existing.createdAt).getTime() < REVISION_RESERVATION_STALE_MS;
      // Either a subtask already answers this round, or another request is creating it right now.
      if (existing.subtaskId || fresh) {
        throw new Error(REVISION_OPEN);
      }
      // A reservation from a request that stopped before its subtask was saved: clear it and try again.
      await existing.destroy({ transaction: tx });
    }
    return DesignRevisionSubtask.create(
      { organizationId, taskId, deliverableId, versionId: version.id, subtaskId: null, createdBy: userId },
      { transaction: tx },
    );
  });

  const parent = await Task.findOne({ where: { id: taskId, organizationId }, attributes: ['priority'] });
  let subtask: { id: string };
  try {
    // The existing subtask service: its permissions, the parent deadline rule and the assignee notification all apply.
    subtask = (await createSubtask(userRole, userId, organizationId, taskId, {
      title,
      description: input.description?.trim() || version.decisionComment || null,
      priority: (input.priority as never) ?? (parent?.priority as never) ?? undefined,
      deadline: input.deadline ?? null,
      assigneeId: input.assigneeId ?? version.submittedBy ?? version.uploadedBy ?? null,
    })) as unknown as { id: string };
  } catch (err) {
    await reservation.destroy();
    throw err;
  }
  await reservation.update({ subtaskId: subtask.id });
  return { subtaskId: subtask.id, title, versionId: version.id };
}

/** The revision subtasks answering this design, newest first, for the people who may open each one. */
export async function listRevisionSubtasks(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<
  Array<{
    subtaskId: string;
    parentTaskId: string;
    versionId: string;
    title: string;
    status: string | null;
    deadline: string | null;
    assigneeId: number | null;
  }>
> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }
  const links = await DesignRevisionSubtask.findAll({
    where: { organizationId, taskId, deliverableId, subtaskId: { [Op.ne]: null } },
    order: [['createdAt', 'DESC']],
  });
  if (links.length === 0) return [];
  const records = await Task.findAll({
    where: { organizationId, id: links.map((l) => l.subtaskId as string) },
  });
  const scope = await subtaskScope(userRole, userId, organizationId);
  const statuses = await TaskStatus.findAll({ where: { organizationId } });
  const statusName = new Map(statuses.map((s) => [s.id, s.name]));
  const byId = new Map(records.map((r) => [r.id, r]));
  const rows: Array<{
    subtaskId: string;
    parentTaskId: string;
    versionId: string;
    title: string;
    status: string | null;
    deadline: string | null;
    assigneeId: number | null;
  }> = [];
  for (const link of links) {
    const record = byId.get(link.subtaskId as string);
    // A subtask the viewer may not open is not listed: its existence is not shown either.
    if (!record || !mayOpenSubtask(scope, record)) continue;
    rows.push({
      subtaskId: record.id,
      parentTaskId: taskId,
      versionId: link.versionId,
      title: record.title,
      status: statusName.get(record.statusId) ?? null,
      deadline: record.deadline,
      assigneeId: record.assigneeId,
    });
  }
  return rows;
}
