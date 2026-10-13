import { Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { User } from '../models/user.model';
import { Department } from '../models/department.model';
import { Role, TaskActivityAction, TaskPriority, TaskType } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import * as taskReviewService from './task-review.service';
import { canAssignTo } from './user.service';
import { effectiveSubtaskProgress } from './task-progress.service';
import {
  createActivityLog,
  ensureTaskMember,
  getCompletedStatus,
  resolveTaskStatus,
} from './task-activity.service';

const taskAuthorization = new TaskAuthorizationService();

const SUBTASK_STATUS_ATTRS = ['id', 'name', 'color', 'isCompleted', 'sortOrder', 'isDefault'];
const SUBTASK_ASSIGNEE_ATTRS = [
  'id',
  'name',
  'email',
  'avatar',
  'departmentId',
  'status',
];

export interface SubtaskListRow {
  id: string;
  taskId: string;
  title: string;
  completed: boolean;
  sortOrder: number;
  assignee: Record<string, unknown> | null;
  status: Record<string, unknown> | null;
  progress: number;
  deadline: string | null;
}

function toSubtaskListRow(task: Task): SubtaskListRow {
  const t = task.toJSON() as any;
  return {
    id: t.id,
    taskId: t.parentTaskId,
    title: t.title,
    completed: t.taskStatus?.isCompleted === true,
    sortOrder: t.sortOrder ?? 0,
    assignee: t.assignee || null,
    status: t.taskStatus || null,
    progress: effectiveSubtaskProgress(
      Number(t.progress) || 0,
      t.taskStatus?.isCompleted === true,
    ),
    deadline: t.deadline,
  };
}

async function findSubtask(
  taskId: string,
  subtaskId: string,
  organizationId: string,
): Promise<Task> {
  const record = await Task.findOne({
    where: {
      id: subtaskId,
      parentTaskId: taskId,
      organizationId,
      taskType: TaskType.SUBTASK,
    },
    include: [{ model: TaskStatus, as: 'taskStatus', attributes: SUBTASK_STATUS_ATTRS }],
  });
  if (!record) {
    throw new Error('Subtask not found');
  }
  return record;
}

async function assertAssigneeEligible(
  organizationId: string,
  assigneeId: number,
  actorId: number,
  actorRole: Role,
): Promise<void> {
  const assignee = await User.findOne({
    where: { id: assigneeId, organizationId, status: 'ACTIVE' },
  });
  if (!assignee || !(await canAssignTo(organizationId, actorId, actorRole, assigneeId))) {
    throw new Error('Assignee not found in your organization');
  }
}

async function validateStatus(organizationId: string, statusId?: string): Promise<string> {
  if (statusId === undefined) {
    return resolveTaskStatus(organizationId);
  }
  const status = await TaskStatus.findOne({
    where: { id: statusId, organizationId },
  });
  if (!status) {
    throw new Error('Task status not found in your organization');
  }
  return statusId;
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
    where: {
      parentTaskId: taskId,
      organizationId,
      taskType: TaskType.SUBTASK,
    },
    include: [
      { model: TaskStatus, as: 'taskStatus', attributes: SUBTASK_STATUS_ATTRS },
      { model: User, as: 'assignee', attributes: SUBTASK_ASSIGNEE_ATTRS },
    ],
    order: [
      ['sortOrder', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  });

  return rows.map(toSubtaskListRow);
}

export async function createSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  data: {
    title: string;
    description?: string;
    priority?: TaskPriority;
    deadline?: string | null;
    assigneeId?: number | null;
    statusId?: string;
    estimatedHours?: number | null;
    sortOrder?: number;
  },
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
    await assertAssigneeEligible(organizationId, data.assigneeId, userId, userRole);
  }

  const statusId = await validateStatus(organizationId, data.statusId);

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
        description: data.description ?? null,
        priority: data.priority ?? TaskPriority.MEDIUM,
        deadline: data.deadline ?? null,
        estimatedHours: data.estimatedHours ?? null,
        statusId,
        progress: 0,
        sortOrder,
        assigneeId: data.assigneeId ?? null,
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
      await createActivityLog(
        organizationId,
        record.id,
        userId,
        TaskActivityAction.ASSIGNED,
        { field: 'assigneeId', old: null, new: data.assigneeId },
        tx,
      );
    }

    const saved = await getSubtaskWithIncludes(record.id, organizationId, tx);
    return saved ? toSubtaskListRow(saved) : toSubtaskListRow(record);
  });
}

export async function getSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  subtaskId: string,
) {
  await findSubtask(taskId, subtaskId, organizationId);
  return taskReviewService.getTaskReviewPage(userRole, userId, organizationId, subtaskId);
}

async function getSubtaskWithIncludes(
  subtaskId: string,
  organizationId: string,
  tx?: Transaction,
): Promise<Task | null> {
  return Task.findOne({
    where: { id: subtaskId, organizationId },
    transaction: tx,
    include: [
      { model: TaskStatus, as: 'taskStatus', attributes: SUBTASK_STATUS_ATTRS },
      { model: User, as: 'assignee', attributes: SUBTASK_ASSIGNEE_ATTRS },
      { model: Department, as: 'department', attributes: ['id', 'name', 'code'] },
    ],
  });
}

export async function updateSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  subtaskId: string,
  data: {
    title?: string;
    description?: string;
    priority?: TaskPriority;
    deadline?: string | null;
    assigneeId?: number | null;
    statusId?: string;
    progress?: number;
    estimatedHours?: number | null;
    actualHours?: number | null;
    completed?: boolean;
    sortOrder?: number;
  },
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canUpdateSubtask(ctx)) {
    throw new Error('Forbidden');
  }

  const record = await findSubtask(taskId, subtaskId, organizationId);

  // Keeping the current assignee is always fine; only a new one is checked against the rule.
  if (data.assigneeId !== undefined && data.assigneeId !== null && data.assigneeId !== record.assigneeId) {
    await assertAssigneeEligible(organizationId, data.assigneeId, userId, userRole);
  }

  if (data.statusId !== undefined) {
    data.statusId = await validateStatus(organizationId, data.statusId);
  }

  const wasCompleted = record.taskStatus?.isCompleted === true;
  const willComplete = data.completed === true;

  return sequelize.transaction(async (tx: Transaction) => {
    const updates: Record<string, unknown> = {};
    if (data.title !== undefined) updates.title = data.title;
    if (data.description !== undefined) updates.description = data.description;
    if (data.priority !== undefined) updates.priority = data.priority;
    if (data.deadline !== undefined) updates.deadline = data.deadline;
    if (data.assigneeId !== undefined) updates.assigneeId = data.assigneeId;
    if (data.progress !== undefined) updates.progress = data.progress;
    if (data.estimatedHours !== undefined) updates.estimatedHours = data.estimatedHours;
    if (data.actualHours !== undefined) updates.actualHours = data.actualHours;
    if (data.sortOrder !== undefined) updates.sortOrder = data.sortOrder;
    if (data.completed !== undefined) {
      updates.statusId = willComplete
        ? (await getCompletedStatus(organizationId)).id
        : await resolveTaskStatus(organizationId);
    } else if (data.statusId !== undefined) {
      updates.statusId = data.statusId;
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

    if (data.assigneeId !== undefined && data.assigneeId !== null) {
      await ensureTaskMember(organizationId, record.id, data.assigneeId, tx);
    }

    const saved = await getSubtaskWithIncludes(record.id, organizationId, tx);
    return saved ? toSubtaskListRow(saved) : toSubtaskListRow(record);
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