import { Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { User } from '../models/user.model';
import { ProjectMember } from '../models/project-member.model';
import { Role, TaskActivityAction, TaskType } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import {
  createActivityLog,
  ensureTaskMember,
  getCompletedStatus,
  resolveTaskStatus,
} from './task-activity.service';

const taskAuthorization = new TaskAuthorizationService();

export interface SubtaskView {
  id: string;
  taskId: string;
  title: string;
  completed: boolean;
  sortOrder: number;
}

function toSubtaskView(task: Task): SubtaskView {
  const t = task.toJSON() as any;
  return {
    id: t.id,
    taskId: t.parentTaskId,
    title: t.title,
    completed: t.taskStatus?.isCompleted === true,
    sortOrder: t.sortOrder ?? 0,
  };
}

async function findSubtask(taskId: string, subtaskId: string, organizationId: string): Promise<Task> {
  const record = await Task.findOne({
    where: { id: subtaskId, parentTaskId: taskId, organizationId },
    include: [{ model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'isCompleted'] }],
  });
  if (!record) {
    throw new Error('Subtask not found');
  }
  return record;
}

async function assertAssigneeInProject(
  organizationId: string,
  projectId: string,
  departmentId: number | null,
  assigneeId: number,
): Promise<void> {
  const assignee = await User.findOne({
    where: { id: assigneeId, organizationId, status: 'ACTIVE' },
  });
  if (!assignee) {
    throw new Error('Assignee not found in your organization');
  }
  if (assignee.departmentId !== departmentId) {
    throw new Error("Assignee is not part of this task's department");
  }
  const membership = await ProjectMember.findOne({
    where: { organizationId, projectId, userId: assigneeId },
  });
  if (!membership) {
    throw new Error('Assignee is not a member of this project');
  }
}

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

  const rows = await Task.findAll({
    where: { parentTaskId: taskId, organizationId },
    include: [{ model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'isCompleted'] }],
    order: [
      ['sortOrder', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  });

  return rows.map(toSubtaskView);
}

export async function createSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  data: { title: string; sortOrder?: number; assigneeId?: number },
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canCreateTask(ctx)) {
    throw new Error('Forbidden');
  }

  const parent = ctx.task!;
  if (parent.taskType === TaskType.SUBTASK) {
    throw new Error('Subtasks cannot contain subtasks');
  }

  if (data.assigneeId) {
    await assertAssigneeInProject(organizationId, parent.projectId, parent.departmentId, data.assigneeId);
  }

  const statusId = await resolveTaskStatus(organizationId);

  return sequelize.transaction(async (tx: Transaction) => {
    let sortOrder = data.sortOrder;
    if (sortOrder === undefined) {
      const max = (await Task.max('sortOrder', {
        where: { parentTaskId: taskId },
      })) as number | null;
      sortOrder = (max ?? -1) + 1;
    }

    const record = await Task.create(
      {
        organizationId,
        projectId: parent.projectId,
        departmentId: parent.departmentId,
        parentTaskId: taskId,
        taskType: TaskType.SUBTASK,
        title: data.title,
        statusId,
        progress: 0,
        sortOrder,
        assigneeId: data.assigneeId || null,
        createdBy: userId,
      },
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

    if (data.assigneeId) {
      await ensureTaskMember(organizationId, record.id, data.assigneeId, tx);
    }

    return toSubtaskView(record);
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

  const record = await findSubtask(taskId, subtaskId, organizationId);

  const wasCompleted = record.taskStatus?.isCompleted === true;
  const willComplete = data.completed === true;

  return sequelize.transaction(async (tx: Transaction) => {
    const updates: Record<string, unknown> = {};
    if (data.title !== undefined) {
      updates.title = data.title;
    }
    if (data.sortOrder !== undefined) {
      updates.sortOrder = data.sortOrder;
    }
    if (data.completed !== undefined) {
      updates.statusId = willComplete
        ? (await getCompletedStatus(organizationId)).id
        : await resolveTaskStatus(organizationId);
    }
    if (Object.keys(updates).length > 0) {
      await record.update(updates, { transaction: tx });
    }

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

    return toSubtaskView(record);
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

  const record = await findSubtask(taskId, subtaskId, organizationId);

  await sequelize.transaction(async (tx: Transaction) => {
    await record.destroy({ transaction: tx });
  });
}
