import { Op, Transaction } from 'sequelize';
import type { Task } from '../models/task.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { TaskMember } from '../models/task-member.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskActivityAction } from '../types';

export async function createActivityLog(
  organizationId: string,
  taskId: string,
  userId: number,
  action: TaskActivityAction,
  details?: object | null,
  transaction?: Transaction,
): Promise<void> {
  await TaskActivityLog.create(
    { organizationId, taskId, userId, action, details: details || null },
    { transaction },
  );
}

export async function ensureTaskMember(
  organizationId: string,
  taskId: string,
  userId: number,
  transaction?: Transaction,
): Promise<void> {
  const existing = await TaskMember.findOne({ where: { taskId, userId }, transaction });
  if (!existing) {
    await TaskMember.create(
      { organizationId, taskId, userId, joinedAt: new Date() },
      { transaction },
    );
  }
}

/**
 * The subtasks a task's assignee handed out are reviewed by whoever has the task. When the task changes hands, so does that
 * review: the previous assignee no longer decides them and the new one does. Who handed them out stays in their history.
 */
export async function handOverSubtasks(
  task: Task,
  previousAssigneeId: number | null,
  assigneeId: number | null,
  transaction: Transaction,
): Promise<void> {
  if (task.parentTaskId || previousAssigneeId === null || assigneeId === null || previousAssigneeId === assigneeId) return;
  const { Task: Tasks } = await import('../models/task.model');
  await Tasks.update(
    { assignedBy: assigneeId },
    { where: { organizationId: task.organizationId, parentTaskId: task.id, assignedBy: previousAssigneeId }, transaction },
  );
}

/**
 * Who counts as having given the work out, which decides who reviews it. A subtask handed out by the person doing its parent
 * stays theirs to review when someone above them changes its assignee; otherwise it is whoever made the change.
 */
export async function assignerAfter(
  task: Task,
  assigneeId: number,
  actorId: number,
  transaction: Transaction,
): Promise<number> {
  const current = task.assignedBy ?? null;
  if (!task.parentTaskId || current === null || current === assigneeId) return actorId;
  const { Task: Tasks } = await import('../models/task.model');
  const parent = await Tasks.findOne({
    where: { id: task.parentTaskId, organizationId: task.organizationId },
    attributes: ['assigneeId'],
    transaction,
  });
  return parent?.assigneeId === current ? current : actorId;
}

/**
 * Gives existing work to someone else: the new assignee, who gave it to them, the members, and the history entry, together.
 * The previous assignee's membership ends here. Keeping the same person changes and records nothing.
 * The caller holds the task's row lock.
 */
export async function changeAssignee(
  task: Task,
  assigneeId: number,
  actorId: number,
  transaction: Transaction,
): Promise<void> {
  const previous = task.assigneeId ?? null;
  await ensureTaskMember(task.organizationId, task.id, assigneeId, transaction);
  if (previous === assigneeId) return;
  if (previous !== null) {
    await TaskMember.destroy({ where: { taskId: task.id, userId: previous }, transaction });
  }
  const assignedBy = await assignerAfter(task, assigneeId, actorId, transaction);
  await task.update({ assigneeId, assignedBy, updatedBy: actorId }, { transaction });
  await handOverSubtasks(task, previous, assigneeId, transaction);
  await createActivityLog(
    task.organizationId,
    task.id,
    actorId,
    TaskActivityAction.OWNER_CHANGED,
    { field: 'assigneeId', old: previous, new: assigneeId },
    transaction,
  );
}

export async function resolveTaskStatus(organizationId: string, statusId?: string): Promise<string> {
  if (statusId) {
    const status = await TaskStatus.findOne({ where: { id: statusId, organizationId } });
    if (!status) {
      throw new Error('Task status not found in your organization');
    }
    return statusId;
  }

  const defaultStatus = await TaskStatus.findOne({
    where: { organizationId, isDefault: true },
    order: [['sortOrder', 'ASC']],
  });
  if (defaultStatus) {
    return defaultStatus.id;
  }

  const firstStatus = await TaskStatus.findOne({
    where: { organizationId },
    order: [['sortOrder', 'ASC']],
  });
  if (firstStatus) {
    return firstStatus.id;
  }

  throw new Error('No task status found. Please create a task status first.');
}

export async function findTaskStatusByName(
  organizationId: string,
  name: string,
): Promise<TaskStatus | null> {
  return TaskStatus.findOne({
    where: { organizationId, name: { [Op.iLike]: name } },
    order: [['sortOrder', 'ASC']],
  });
}

export async function getUnderReviewStatus(organizationId: string): Promise<TaskStatus> {
  const status = await findTaskStatusByName(organizationId, 'Under Review');
  if (!status) {
    throw new Error('Under Review status not found. Configure a "Under Review" task status.');
  }
  return status;
}

export async function getCompletedStatus(organizationId: string): Promise<TaskStatus> {
  let status = await TaskStatus.findOne({
    where: { organizationId, isCompleted: true },
    order: [['sortOrder', 'ASC']],
  });
  if (!status) {
    status = await findTaskStatusByName(organizationId, 'Completed');
  }
  if (!status) {
    throw new Error('Completed status not found. Configure a completed task status.');
  }
  return status;
}

export async function getAssignedStatus(organizationId: string): Promise<TaskStatus> {
  const status = await findTaskStatusByName(organizationId, 'Assigned');
  if (!status) {
    throw new Error('Assigned status not found. Configure an "Assigned" task status.');
  }
  return status;
}

export async function getRevisionRequiredStatus(organizationId: string): Promise<TaskStatus> {
  let status = await findTaskStatusByName(organizationId, 'Revision Required');
  if (!status) {
    status = await TaskStatus.findOne({
      where: { organizationId, isCompleted: false, isArchived: false },
      order: [['sortOrder', 'ASC']],
    });
  }
  if (!status) {
    throw new Error('Revision status not found. Configure a task status.');
  }
  return status;
}
