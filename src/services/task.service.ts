import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskSubtask } from '../models/task-subtask.model';
import { TaskMember } from '../models/task-member.model';
import { TaskComment } from '../models/task-comment.model';
import { TaskAttachment } from '../models/task-attachment.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { TaskStatus } from '../models/task-status.model';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { Department } from '../models/department.model';
import { User } from '../models/user.model';
import { Role as RoleEnum, TaskActivityAction, TaskPriority } from '../types';

interface TaskListQuery {
  page?: number;
  limit?: number;
  search?: string;
  statusId?: string;
  priority?: string;
  departmentId?: number;
  assigneeId?: number;
}

interface CreateTaskInput {
  title: string;
  description?: string;
  priority?: TaskPriority;
  deadline?: string;
  departmentId?: number;
  assigneeId?: number;
  statusId?: string;
  estimatedHours?: number;
}

interface UpdateTaskInput {
  title?: string;
  description?: string;
  priority?: TaskPriority;
  deadline?: string | null;
  departmentId?: number | null;
  assigneeId?: number | null;
  statusId?: string;
  progress?: number;
  estimatedHours?: number | null;
  actualHours?: number | null;
}

const TASK_LIST_INCLUDE = [
  { model: User, as: 'assignee', attributes: ['id', 'name', 'email', 'avatar'] },
  { model: Department, as: 'department', attributes: ['id', 'name'] },
  { model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'color'] },
];

const TASK_DETAIL_INCLUDE = [
  { model: User, as: 'assignee', attributes: ['id', 'name', 'email', 'avatar'] },
  { model: Department, as: 'department', attributes: ['id', 'name'] },
  { model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'color'] },
  { model: User, as: 'creator', attributes: ['id', 'name', 'email', 'avatar'] },
  { model: User, as: 'updater', attributes: ['id', 'name', 'email', 'avatar'] },
  { model: TaskSubtask, as: 'subtasks', attributes: ['id', 'title', 'completed', 'sortOrder'] },
  { model: TaskMember, as: 'taskMembers', include: [{ model: User, attributes: ['id', 'name', 'email', 'avatar'] }] },
];

async function validateProjectAccess(organizationId: string, projectId: string): Promise<Project> {
  const project = await Project.findOne({ where: { id: projectId, organizationId } });
  if (!project) {
    throw new Error('Project not found');
  }
  return project;
}

async function validateTaskAccess(organizationId: string, taskId: string): Promise<Task> {
  const task = await Task.findOne({ where: { id: taskId, organizationId } });
  if (!task) {
    throw new Error('Task not found');
  }
  return task;
}

async function checkProjectMembership(organizationId: string, userId: number, projectId: string): Promise<{ isManager: boolean; isMember: boolean }> {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['managerId'],
  });
  if (!project) {
    throw new Error('Project not found');
  }

  const isManager = project.managerId === userId;
  const member = await ProjectMember.findOne({ where: { projectId, userId } });
  const isMember = !!member;

  return { isManager, isMember };
}

async function createActivityLog(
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

async function ensureTaskMember(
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

function canWrite(userRole: RoleEnum, isManager: boolean): boolean {
  return userRole === RoleEnum.OWNER || userRole === RoleEnum.ADMIN || isManager;
}

function canRead(userRole: RoleEnum, isManager: boolean, isMember: boolean): boolean {
  return userRole === RoleEnum.OWNER || userRole === RoleEnum.ADMIN || isManager || isMember;
}

export async function getTasksByProject(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
  query: TaskListQuery,
) {
  const project = await validateProjectAccess(organizationId, projectId);
  const { isManager, isMember } = await checkProjectMembership(organizationId, userId, projectId);

  if (!canRead(userRole, isManager, isMember)) {
    throw new Error('Forbidden');
  }

  const page = query.page || 1;
  const limit = query.limit || 20;
  const offset = (page - 1) * limit;

  const where: any = { organizationId, projectId };

  if (query.search) {
    where[Op.or] = [
      { title: { [Op.iLike]: `%${query.search}%` } },
      { description: { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  if (query.statusId) {
    where.statusId = query.statusId;
  }

  if (query.priority) {
    where.priority = query.priority;
  }

  if (query.departmentId) {
    where.departmentId = query.departmentId;
  }

  if (query.assigneeId) {
    where.assigneeId = query.assigneeId;
  }

  const { rows, count } = await Task.findAndCountAll({
    where,
    limit,
    offset,
    order: [
      ['deadline', 'ASC'],
      ['createdAt', 'DESC'],
    ],
    include: TASK_LIST_INCLUDE,
  });

  const taskIds = rows.map((t) => t.id);

  const subtaskCounts: Record<string, number> = {};
  const completedSubtaskCounts: Record<string, number> = {};
  const attachmentCounts: Record<string, number> = {};
  const commentCounts: Record<string, number> = {};

  if (taskIds.length > 0) {
    const subtaskRows = await TaskSubtask.findAll({
      attributes: ['taskId', [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
      where: { taskId: { [Op.in]: taskIds } },
      group: ['taskId'],
      raw: true,
    });
    (subtaskRows as any[]).forEach((r: any) => { subtaskCounts[r.taskId] = Number(r.count); });

    const completedSubtaskRows = await TaskSubtask.findAll({
      attributes: ['taskId', [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
      where: { taskId: { [Op.in]: taskIds }, completed: true },
      group: ['taskId'],
      raw: true,
    });
    (completedSubtaskRows as any[]).forEach((r: any) => { completedSubtaskCounts[r.taskId] = Number(r.count); });

    const attachmentRows = await TaskAttachment.findAll({
      attributes: ['taskId', [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
      where: { taskId: { [Op.in]: taskIds } },
      group: ['taskId'],
      raw: true,
    });
    (attachmentRows as any[]).forEach((r: any) => { attachmentCounts[r.taskId] = Number(r.count); });

    const commentRows = await TaskComment.findAll({
      attributes: ['taskId', [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
      where: { taskId: { [Op.in]: taskIds } },
      group: ['taskId'],
      raw: true,
    });
    (commentRows as any[]).forEach((r: any) => { commentCounts[r.taskId] = Number(r.count); });
  }

  const data = rows.map((task) => {
    const t = task.toJSON();
    return {
      ...t,
      subtaskCount: subtaskCounts[task.id] || 0,
      completedSubtasks: completedSubtaskCounts[task.id] || 0,
      attachmentsCount: attachmentCounts[task.id] || 0,
      commentsCount: commentCounts[task.id] || 0,
    };
  });

  return {
    data,
    pagination: {
      page,
      limit,
      total: count,
      totalPages: Math.ceil(count / limit),
    },
  };
}

export async function getTaskById(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  taskId: string,
) {
  const task = await validateTaskAccess(organizationId, taskId);
  const { isManager, isMember } = await checkProjectMembership(organizationId, userId, task.projectId);

  if (!canRead(userRole, isManager, isMember)) {
    throw new Error('Forbidden');
  }

  const fullTask = await Task.findOne({
    where: { id: taskId, organizationId },
    include: TASK_DETAIL_INCLUDE,
  });

  if (!fullTask) {
    throw new Error('Task not found');
  }

  const commentsCount = await TaskComment.count({ where: { taskId } });
  const attachmentsCount = await TaskAttachment.count({ where: { taskId } });
  const activityCount = await TaskActivityLog.count({ where: { taskId } });

  const result = fullTask.toJSON();
  return {
    ...result,
    commentsCount,
    attachmentsCount,
    activityCount,
  };
}

export async function createTask(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
  data: CreateTaskInput,
) {
  const project = await validateProjectAccess(organizationId, projectId);
  const { isManager, isMember } = await checkProjectMembership(organizationId, userId, projectId);

  if (!canWrite(userRole, isManager)) {
    throw new Error('Forbidden');
  }

  if (data.departmentId) {
    const dept = await Department.findOne({ where: { id: data.departmentId, organizationId } });
    if (!dept) {
      throw new Error('Department not found in your organization');
    }
  }

  if (data.assigneeId) {
    const assignee = await User.findOne({ where: { id: data.assigneeId, organizationId } });
    if (!assignee) {
      throw new Error('Assignee not found in your organization');
    }
    const pm = await ProjectMember.findOne({ where: { projectId, userId: data.assigneeId } });
    if (!pm) {
      throw new Error('Assignee is not a member of this project');
    }
  }

  let statusId = data.statusId;
  if (!statusId) {
    const defaultStatus = await TaskStatus.findOne({
      where: { organizationId, isDefault: true },
      order: [['sortOrder', 'ASC']],
    });
    statusId = defaultStatus?.id;
    if (!statusId) {
      const firstStatus = await TaskStatus.findOne({
        where: { organizationId },
        order: [['sortOrder', 'ASC']],
      });
      statusId = firstStatus?.id;
    }
    if (!statusId) {
      throw new Error('No task status found. Please create a task status first.');
    }
  } else {
    const status = await TaskStatus.findOne({ where: { id: statusId, organizationId } });
    if (!status) {
      throw new Error('Task status not found in your organization');
    }
  }

  return sequelize.transaction(async (t: Transaction) => {
    const task = await Task.create(
      {
        organizationId,
        projectId,
        title: data.title,
        description: data.description || null,
        priority: data.priority || TaskPriority.MEDIUM,
        statusId,
        progress: 0,
        deadline: data.deadline || null,
        departmentId: data.departmentId || null,
        assigneeId: data.assigneeId || null,
        estimatedHours: data.estimatedHours || null,
        createdBy: userId,
      },
      { transaction: t },
    );

    await createActivityLog(organizationId, task.id, userId, TaskActivityAction.CREATED, null, t);

    if (data.assigneeId) {
      await ensureTaskMember(organizationId, task.id, data.assigneeId, t);
      await createActivityLog(
        organizationId, task.id, userId, TaskActivityAction.ASSIGNED,
        { assigneeId: data.assigneeId },
        t,
      );
    }

    return task;
  });
}

export async function updateTask(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  taskId: string,
  data: UpdateTaskInput,
) {
  const task = await validateTaskAccess(organizationId, taskId);
  const { isManager, isMember } = await checkProjectMembership(organizationId, userId, task.projectId);

  if (!canWrite(userRole, isManager)) {
    const isAssignee = task.assigneeId === userId;
    const isStatusOrProgressOnly = Object.keys(data).every((k) => k === 'statusId' || k === 'progress');
    if (!isAssignee || !isStatusOrProgressOnly) {
      throw new Error('Forbidden');
    }
  }

  if (data.departmentId !== undefined) {
    if (data.departmentId !== null) {
      const dept = await Department.findOne({ where: { id: data.departmentId, organizationId } });
      if (!dept) {
        throw new Error('Department not found in your organization');
      }
    }
  }

  if (data.assigneeId !== undefined && data.assigneeId !== null) {
    const assignee = await User.findOne({ where: { id: data.assigneeId, organizationId } });
    if (!assignee) {
      throw new Error('Assignee not found in your organization');
    }
  }

  if (data.statusId) {
    const status = await TaskStatus.findOne({ where: { id: data.statusId, organizationId } });
    if (!status) {
      throw new Error('Task status not found in your organization');
    }
  }

  return sequelize.transaction(async (t: Transaction) => {
    const changes: Record<string, { old: any; new: any }> = {};

    if (data.title !== undefined && data.title !== task.title) changes.title = { old: task.title, new: data.title };
    if (data.description !== undefined && data.description !== task.description) changes.description = { old: task.description, new: data.description };
    if (data.priority !== undefined && data.priority !== task.priority) {
      changes.priority = { old: task.priority, new: data.priority };
      await createActivityLog(organizationId, task.id, userId, TaskActivityAction.PRIORITY_CHANGED, { from: task.priority, to: data.priority }, t);
    }
    if (data.deadline !== undefined && data.deadline !== task.deadline) changes.deadline = { old: task.deadline, new: data.deadline };
    if (data.departmentId !== undefined && data.departmentId !== task.departmentId) changes.departmentId = { old: task.departmentId, new: data.departmentId };
    if (data.statusId !== undefined && data.statusId !== task.statusId) {
      changes.statusId = { old: task.statusId, new: data.statusId };
      await createActivityLog(organizationId, task.id, userId, TaskActivityAction.STATUS_CHANGED, { from: task.statusId, to: data.statusId }, t);
    }
    if (data.progress !== undefined && data.progress !== task.progress) changes.progress = { old: task.progress, new: data.progress };

    const assigneeChanged = data.assigneeId !== undefined && data.assigneeId !== task.assigneeId;
    if (assigneeChanged) {
      changes.assigneeId = { old: task.assigneeId, new: data.assigneeId };
      await createActivityLog(
        organizationId, task.id, userId, TaskActivityAction.OWNER_CHANGED,
        { from: task.assigneeId, to: data.assigneeId },
        t,
      );
    }
    if (data.estimatedHours !== undefined && data.estimatedHours !== task.estimatedHours) changes.estimatedHours = { old: task.estimatedHours, new: data.estimatedHours };
    if (data.actualHours !== undefined && data.actualHours !== task.actualHours) changes.actualHours = { old: task.actualHours, new: data.actualHours };

    if (Object.keys(changes).length > 0) {
      await createActivityLog(organizationId, task.id, userId, TaskActivityAction.UPDATED, { changes }, t);
    }

    if (data.assigneeId !== undefined) {
      if (data.assigneeId !== null) {
        await ensureTaskMember(organizationId, task.id, data.assigneeId, t);
      }
    }

    await task.update({ ...data, updatedBy: userId }, { transaction: t });

    return task;
  });
}

export async function deleteTask(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  taskId: string,
) {
  const task = await validateTaskAccess(organizationId, taskId);
  const { isManager, isMember } = await checkProjectMembership(organizationId, userId, task.projectId);

  if (!canWrite(userRole, isManager)) {
    throw new Error('Forbidden');
  }

  await task.destroy();
}
