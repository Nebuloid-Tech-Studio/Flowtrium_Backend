import { Transaction } from 'sequelize';
import sequelize from '../config/database';
import { TaskSubtask } from '../models/task-subtask.model';
import { Role, TaskActivityAction } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { createActivityLog } from './task-activity.service';

const taskAuthorization = new TaskAuthorizationService();

export async function listSubtasks(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  return TaskSubtask.findAll({
    where: { taskId },
    order: [
      ['sortOrder', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  });
}

export async function createSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  data: { title: string; sortOrder?: number },
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canManageSubtasks(ctx)) {
    throw new Error('Forbidden');
  }

  let sortOrder = data.sortOrder;
  if (sortOrder === undefined) {
    const max = (await TaskSubtask.max('sortOrder', { where: { taskId } })) as number | null;
    sortOrder = (max ?? -1) + 1;
  }

  return sequelize.transaction(async (tx: Transaction) => {
    const record = await TaskSubtask.create(
      { taskId, title: data.title, sortOrder, completed: false },
      { transaction: tx },
    );

    await createActivityLog(
      organizationId,
      taskId,
      userId,
      TaskActivityAction.SUBTASK_CREATED,
      { subtaskId: record.id, title: record.title },
      tx,
    );

    return record;
  });
}

export async function updateSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  subtaskId: string,
  data: { title?: string; completed?: boolean; sortOrder?: number },
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canUpdateSubtask(ctx)) {
    throw new Error('Forbidden');
  }

  const record = await TaskSubtask.findOne({ where: { id: subtaskId, taskId } });
  if (!record) {
    throw new Error('Subtask not found');
  }

  const wasCompleted = record.completed;
  const willComplete = data.completed === true;

  return sequelize.transaction(async (tx: Transaction) => {
    await record.update(data, { transaction: tx });

    if (!wasCompleted && willComplete) {
      await createActivityLog(
        organizationId,
        taskId,
        userId,
        TaskActivityAction.SUBTASK_COMPLETED,
        { subtaskId: record.id, title: record.title },
        tx,
      );
    }

    return record;
  });
}

export async function deleteSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  subtaskId: string,
): Promise<void> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canManageSubtasks(ctx)) {
    throw new Error('Forbidden');
  }

  const record = await TaskSubtask.findOne({ where: { id: subtaskId, taskId } });
  if (!record) {
    throw new Error('Subtask not found');
  }

  await sequelize.transaction(async (tx: Transaction) => {
    await record.destroy({ transaction: tx });
  });
}
