import { Op, Transaction } from 'sequelize';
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
