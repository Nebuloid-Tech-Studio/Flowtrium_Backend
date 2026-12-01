/**
 * A revision subtask answers a design that was rejected or needs changes. It is a genuine subtask of the design's task,
 * created by the existing subtask service (its permissions, the two-way deadline rule and the assignee rule all apply),
 * and linked to the design version it answers. Several revision subtasks may answer the same version.
 *
 * Atomicity and idempotency: the subtask and its link are created in ONE transaction, after the project and the design
 * are locked. The client's idempotency key is unique per design: a retry with the same key finds the link and creates
 * nothing; concurrent requests with one key queue on the design lock and the second finds the first's link. A failure
 * anywhere rolls back both, so no link is left without its subtask and no subtask without its link. The assignment notice
 * goes out only after the commit.
 */
import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { DesignRevisionSubtask } from '../models/design-revision-subtask.model';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { Role, TaskPriority } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { mayOpenSubtask, subtaskScope } from './task-visibility';
import {
  REOPEN_PROJECT_ARCHIVED,
  REOPEN_PROJECT_COMPLETED,
  REVISION_KEY_INVALID,
  REVISION_TITLE_REQUIRED,
  isIdempotencyKey,
  revisionSourceRefusal,
} from './design-reopen-rules';
import { PROJECT_ARCHIVED_DECISIONS, PROJECT_ARCHIVED_LOCKED, PROJECT_COMPLETED_LOCKED } from './task-status-rules';
import { WITHDRAWN_NO_REVISION } from './design-withdrawal-rules';

const taskAuthorization = new TaskAuthorizationService();

export interface RevisionSubtaskInput {
  versionId: string;
  /** Made by the client once per action and resent unchanged on retry. */
  idempotencyKey: string;
  title: string;
  description?: string | null;
  assigneeId?: number | null;
  priority?: string;
  deadline?: string | null;
}

export interface RevisionSubtaskResult {
  subtaskId: string;
  title: string;
  versionId: string;
  /** False when this key had already created the subtask (a retry): nothing new was made. */
  created: boolean;
}

/**
 * Only the person the task is assigned to may ask for a revision subtask, whatever their role. The reviewer gives the
 * feedback and decides the design; the assignee decides whether to revise it personally or to delegate the revision.
 * An Owner, Manager, Admin or Super Admin who is not the assignee is refused here.
 */
function assertMayAnswerDesign(ctx: Awaited<ReturnType<TaskAuthorizationService['resolve']>>): void {
  if (!ctx.isAssignee) {
    throw new Error('Forbidden');
  }
}

export async function createRevisionSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  input: RevisionSubtaskInput,
): Promise<RevisionSubtaskResult> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  // Given only to people who may view the task, so a closed project's state is not disclosed to anyone else.
  if (!taskAuthorization.canViewTask(ctx)) throw new Error('Forbidden');
  if (ctx.projectCompleted) throw new Error(REOPEN_PROJECT_COMPLETED);
  if (ctx.projectArchived) throw new Error(REOPEN_PROJECT_ARCHIVED);
  assertMayAnswerDesign(ctx);
  if (!isIdempotencyKey(input.idempotencyKey)) {
    throw new Error(REVISION_KEY_INVALID);
  }
  const title = (input.title ?? '').trim();
  if (!title) {
    throw new Error(REVISION_TITLE_REQUIRED);
  }

  // Checked before any lock, so an obvious refusal costs nothing. The same check runs again under the lock below.
  const earlyVersion = await TaskDeliverableVersion.findOne({
    where: { id: input.versionId, deliverableId, organizationId },
  });
  if (!earlyVersion) {
    throw new Error('Version not found');
  }

  const { lockOpenProject } = await import('./project-lock');
  const { createSubtask, completeSubtaskAssignment } = await import('./task-subtask.service');
  const effectiveAssignee = input.assigneeId ?? earlyVersion.submittedBy ?? earlyVersion.uploadedBy ?? null;

  const outcome = await sequelize.transaction(async (tx: Transaction) => {
    // The project first (the decision order), then the design. A completed or archived project takes no new revision.
    try {
      await lockOpenProject(organizationId, ctx.task!.projectId, tx, { decision: true });
    } catch (err) {
      if (err instanceof Error && err.message === PROJECT_COMPLETED_LOCKED) throw new Error(REOPEN_PROJECT_COMPLETED);
      if (err instanceof Error && (err.message === PROJECT_ARCHIVED_LOCKED || err.message === PROJECT_ARCHIVED_DECISIONS)) {
        throw new Error(REOPEN_PROJECT_ARCHIVED);
      }
      throw err;
    }
    const deliverable = await TaskDeliverable.findOne({
      where: { id: deliverableId, taskId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!deliverable) {
      throw new Error('Deliverable not found');
    }

    // A removed design takes no revision subtask: its assignee removed it from the submission.
    if (deliverable.withdrawnAt !== null) {
      throw new Error(WITHDRAWN_NO_REVISION);
    }

    // A retry with the same key: the subtask already exists, so nothing new is created.
    const earlier = await DesignRevisionSubtask.findOne({
      where: { deliverableId, idempotencyKey: input.idempotencyKey },
      transaction: tx,
    });
    if (earlier) {
      return { subtaskId: earlier.subtaskId, versionId: earlier.versionId, created: false };
    }

    // The source is checked again under the lock: the design may have been decided since the read above.
    const version = await TaskDeliverableVersion.findOne({
      where: { id: input.versionId, deliverableId, organizationId },
      transaction: tx,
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

    const parent = await Task.findOne({ where: { id: taskId, organizationId }, attributes: ['priority'], transaction: tx });
    // The requested priority if it is a known value, otherwise the parent's (the default a revision inherits).
    const priority = input.priority === undefined
      ? parent?.priority
      : Object.values(TaskPriority).find((value) => value === input.priority);
    // The existing subtask service: its permissions, the two-way deadline rule and the assignee rule apply. Passing the
    // transaction keeps the subtask inside this one; its assignment notice waits for the commit below.
    const subtask = await createSubtask(
      userRole,
      userId,
      organizationId,
      taskId,
      {
        title,
        description: input.description?.trim() || version.decisionComment || undefined,
        priority,
        deadline: input.deadline ?? null,
        assigneeId: effectiveAssignee,
      },
      { transaction: tx, selfAssignable: true },
    );
    await DesignRevisionSubtask.create(
      {
        organizationId,
        taskId,
        deliverableId,
        versionId: version.id,
        subtaskId: subtask.id,
        idempotencyKey: input.idempotencyKey,
        createdBy: userId,
      },
      { transaction: tx },
    );
    return { subtaskId: subtask.id, versionId: version.id, created: true };
  });

  if (outcome.created && effectiveAssignee !== null) {
    const projectId = ctx.task!.projectId;
    completeSubtaskAssignment(organizationId, projectId, outcome.subtaskId, effectiveAssignee, userId);
  }
  return { subtaskId: outcome.subtaskId, title, versionId: outcome.versionId, created: outcome.created };
}

export interface RevisionSubtaskRow {
  subtaskId: string;
  parentTaskId: string;
  versionId: string;
  title: string;
  status: string | null;
  deadline: string | null;
  assigneeId: number | null;
}

/** The revision subtasks answering this design, newest first, for the people who may open each one. */
export async function listRevisionSubtasks(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<RevisionSubtaskRow[]> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }
  const links = await DesignRevisionSubtask.findAll({
    where: { organizationId, taskId, deliverableId },
    order: [['createdAt', 'DESC']],
  });
  if (links.length === 0) return [];
  const records = await Task.findAll({
    where: { organizationId, id: { [Op.in]: links.map((l) => l.subtaskId) } },
  });
  const scope = await subtaskScope(userRole, userId, organizationId);
  const statuses = await TaskStatus.findAll({ where: { organizationId } });
  const statusName = new Map(statuses.map((st) => [st.id, st.name]));
  const byId = new Map(records.map((r) => [r.id, r]));
  const rows: RevisionSubtaskRow[] = [];
  for (const link of links) {
    const record = byId.get(link.subtaskId);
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
