import { Op, Transaction, ProjectionAlias } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskSubtask } from '../models/task-subtask.model';
import { TaskMember } from '../models/task-member.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { TaskStatus } from '../models/task-status.model';
import { Department } from '../models/department.model';
import { User } from '../models/user.model';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { Role, TaskActivityAction, TaskPriority } from '../types';
import {
  TaskAuthorizationService,
  TaskAccessContext,
  TaskPermissions,
  ProjectMemberRole,
} from './task-authorization.service';

const taskAuthorization = new TaskAuthorizationService();

interface TaskListQuery {
  page?: number;
  limit?: number;
  search?: string;
  statusId?: string;
  priority?: string;
  departmentId?: number;
  assigneeId?: number;
}

interface GlobalTaskListQuery {
  page?: number;
  limit?: number;
  search?: string;
  projectId?: string;
  statusId?: string;
  priority?: string;
  departmentId?: number;
  assigneeId?: number;
  dueDate?: string;
  overdue?: boolean;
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

interface FieldChange {
  field: string;
  old: unknown;
  new: unknown;
}

const TASK_LIST_INCLUDE = [
  { model: User, as: 'assignee', attributes: ['id', 'name', 'email', 'avatar'] },
  { model: Department, as: 'department', attributes: ['id', 'name'] },
  { model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'color'] },
];

const GLOBAL_TASK_LIST_INCLUDE = [
  ...TASK_LIST_INCLUDE,
  { model: Project, as: 'project', attributes: ['id', 'name', 'managerId'] },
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

const TASK_LIST_COUNTS: ProjectionAlias[] = [
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_subtasks" WHERE "task_subtasks"."taskId" = "Task"."id")'), 'subtaskCount'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_subtasks" WHERE "task_subtasks"."taskId" = "Task"."id" AND "task_subtasks"."completed" = true)'), 'completedSubtasks'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_attachments" WHERE "task_attachments"."taskId" = "Task"."id")'), 'attachmentsCount'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_comments" WHERE "task_comments"."taskId" = "Task"."id")'), 'commentsCount'],
];

const TASK_DETAIL_COUNTS: ProjectionAlias[] = [
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_subtasks" WHERE "task_subtasks"."taskId" = "Task"."id")'), 'subtaskCount'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_subtasks" WHERE "task_subtasks"."taskId" = "Task"."id" AND "task_subtasks"."completed" = true)'), 'completedSubtasks'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_comments" WHERE "task_comments"."taskId" = "Task"."id")'), 'commentsCount'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_attachments" WHERE "task_attachments"."taskId" = "Task"."id")'), 'attachmentsCount'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_activity_logs" WHERE "task_activity_logs"."taskId" = "Task"."id")'), 'activityCount'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_members" WHERE "task_members"."taskId" = "Task"."id")'), 'memberCount'],
];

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

async function resolveTaskStatus(organizationId: string, statusId?: string): Promise<string> {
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

function assertAllowedEditor(ctx: TaskAccessContext, data: UpdateTaskInput): void {
  if (taskAuthorization.canEditTask(ctx)) {
    return;
  }

  const onlyStatusOrProgress = Object.keys(data).every((k) => k === 'statusId' || k === 'progress');
  if (!ctx.isAssignee || !onlyStatusOrProgress) {
    throw new Error('Forbidden');
  }
  if (data.statusId !== undefined && !taskAuthorization.canChangeStatus(ctx)) {
    throw new Error('Forbidden');
  }
  if (data.progress !== undefined && !taskAuthorization.canUpdateProgress(ctx)) {
    throw new Error('Forbidden');
  }
}

export async function getTasksByProject(
  userRole: TaskAccessContext['userRole'],
  userId: number,
  organizationId: string,
  projectId: string,
  query: TaskListQuery,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, projectId });

  if (!taskAuthorization.canViewTask(ctx)) {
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

  const rows = await Task.findAll({
    where,
    limit,
    offset,
    order: [
      ['deadline', 'ASC'],
      ['createdAt', 'DESC'],
    ],
    attributes: { include: TASK_LIST_COUNTS },
    include: TASK_LIST_INCLUDE,
    subQuery: false,
  });

  const count = await Task.count({ where });

  const tasks = rows.map((task) => {
    const t = task.toJSON() as any;
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      priority: t.priority,
      progress: t.progress,
      deadline: t.deadline,
      estimatedHours: t.estimatedHours,
      actualHours: t.actualHours,
      statusId: t.statusId,
      assignee: t.assignee,
      department: t.department,
      status: t.taskStatus,
      subtaskCount: Number(t.subtaskCount) || 0,
      completedSubtasks: Number(t.completedSubtasks) || 0,
      attachmentsCount: Number(t.attachmentsCount) || 0,
      commentsCount: Number(t.commentsCount) || 0,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    };
  });

  return {
    tasks,
    pagination: {
      page,
      limit,
      total: count,
      totalPages: Math.ceil(count / limit),
    },
  };
}

function mapTaskListItem(task: Task, permissions: TaskPermissions): Record<string, unknown> {
  const t = task.toJSON() as any;
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    priority: t.priority,
    progress: t.progress,
    deadline: t.deadline,
    estimatedHours: t.estimatedHours,
    actualHours: t.actualHours,
    statusId: t.statusId,
    projectId: t.projectId,
    project: t.project ? { id: t.project.id, name: t.project.name } : null,
    assignee: t.assignee,
    department: t.department,
    status: t.taskStatus,
    subtaskCount: Number(t.subtaskCount) || 0,
    completedSubtasks: Number(t.completedSubtasks) || 0,
    attachmentsCount: Number(t.attachmentsCount) || 0,
    commentsCount: Number(t.commentsCount) || 0,
    permissions,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

async function resolveListPermissions(
  rows: Task[],
  userRole: Role,
  userId: number,
  organizationId: string,
  accessibleProjectIds: string[] | null,
): Promise<Map<string, TaskPermissions>> {
  const permissions = new Map<string, TaskPermissions>();

  let roleByProject = new Map<string, string>();
  if (accessibleProjectIds !== null && accessibleProjectIds.length > 0) {
    const memberships = await ProjectMember.findAll({
      where: { organizationId, userId, projectId: { [Op.in]: accessibleProjectIds } },
      attributes: ['projectId', 'roleInProject'],
    });
    roleByProject = new Map(memberships.map((m) => [m.projectId, m.roleInProject || '']));
  }

  for (const task of rows) {
    const t = task.toJSON() as any;
    const project = t.project || null;
    const rawRole = roleByProject.get(task.projectId) || null;
    const projectRole = rawRole ? taskAuthorization.normalizeRole(rawRole) : null;
    const isProjectMember =
      roleByProject.has(task.projectId) || (project && project.managerId === userId);

    const ctx: TaskAccessContext = {
      userRole,
      userId,
      organizationId,
      project,
      task,
      projectRole,
      isProjectMember,
      isAssignee: task.assigneeId === userId,
    };
    permissions.set(task.id, taskAuthorization.getPermissions(ctx));
  }

  return permissions;
}

export async function getGlobalTasks(
  userRole: Role,
  userId: number,
  organizationId: string,
  query: GlobalTaskListQuery,
) {
  const accessibleProjectIds = await taskAuthorization.resolveGlobalAccess(
    userRole,
    userId,
    organizationId,
  );

  const page = query.page || 1;
  const limit = query.limit || 20;
  const offset = (page - 1) * limit;

  const where: any = { organizationId };

  if (query.projectId) {
    if (accessibleProjectIds === null || accessibleProjectIds.includes(query.projectId)) {
      where.projectId = query.projectId;
    } else {
      where.projectId = { [Op.in]: [] };
    }
  } else if (accessibleProjectIds !== null) {
    where.projectId = { [Op.in]: accessibleProjectIds };
  }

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

  if (query.dueDate) {
    where.deadline = query.dueDate;
  }

  if (query.overdue) {
    const today = new Date().toISOString().slice(0, 10);
    where.deadline = { [Op.lt]: today };
    where.progress = { [Op.lt]: 100 };
  }

  const rows = await Task.findAll({
    where,
    limit,
    offset,
    order: [
      ['deadline', 'ASC'],
      ['createdAt', 'DESC'],
    ],
    attributes: { include: TASK_LIST_COUNTS },
    include: GLOBAL_TASK_LIST_INCLUDE,
    subQuery: false,
  });

  const count = await Task.count({ where });

  const permissionsByTask = await resolveListPermissions(
    rows,
    userRole,
    userId,
    organizationId,
    accessibleProjectIds,
  );

  const tasks = rows.map((task) => mapTaskListItem(task, permissionsByTask.get(task.id)!));

  return {
    tasks,
    pagination: {
      page,
      limit,
      total: count,
      totalPages: Math.ceil(count / limit),
    },
  };
}

export async function getTaskById(
  userRole: TaskAccessContext['userRole'],
  userId: number,
  organizationId: string,
  taskId: string,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const fullTask = await Task.findOne({
    where: { id: taskId, organizationId },
    attributes: { include: TASK_DETAIL_COUNTS },
    include: TASK_DETAIL_INCLUDE,
  });

  if (!fullTask) {
    throw new Error('Task not found');
  }

  const result = fullTask.toJSON() as any;

  const summary = {
    subtaskCount: Number(result.subtaskCount) || 0,
    completedSubtasks: Number(result.completedSubtasks) || 0,
    commentsCount: Number(result.commentsCount) || 0,
    attachmentsCount: Number(result.attachmentsCount) || 0,
    activityCount: Number(result.activityCount) || 0,
    memberCount: Number(result.memberCount) || 0,
  };

  return {
    ...result,
    summary,
    permissions: taskAuthorization.getPermissions(ctx),
  };
}

export async function createTask(
  userRole: TaskAccessContext['userRole'],
  userId: number,
  organizationId: string,
  projectId: string,
  data: CreateTaskInput,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, projectId });

  if (!taskAuthorization.canCreateTask(ctx)) {
    throw new Error('Forbidden');
  }

  // Tasks inherit their Department from their Project.
  const departmentId = ctx.project?.departmentId ?? null;

  if (data.assigneeId) {
    const assignee = await User.findOne({ where: { id: data.assigneeId, organizationId } });
    if (!assignee) {
      throw new Error('Assignee not found in your organization');
    }
    if (assignee.departmentId !== departmentId) {
      throw new Error('Assignee is not part of this project\'s department');
    }
  }

  const statusId = await resolveTaskStatus(organizationId, data.statusId);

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
        departmentId,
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
        { field: 'assigneeId', old: null, new: data.assigneeId },
        t,
      );
    }

    return task;
  });
}

export async function updateTask(
  userRole: TaskAccessContext['userRole'],
  userId: number,
  organizationId: string,
  taskId: string,
  data: UpdateTaskInput,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  const task = ctx.task!;

  assertAllowedEditor(ctx, data);

  if (data.departmentId !== undefined && data.departmentId !== null) {
    const dept = await Department.findOne({ where: { id: data.departmentId, organizationId } });
    if (!dept) {
      throw new Error('Department not found in your organization');
    }
  }

  if (data.assigneeId !== undefined && data.assigneeId !== null) {
    const assignee = await User.findOne({ where: { id: data.assigneeId, organizationId } });
    if (!assignee) {
      throw new Error('Assignee not found in your organization');
    }
  }

  if (data.statusId !== undefined) {
    const status = await TaskStatus.findOne({ where: { id: data.statusId, organizationId } });
    if (!status) {
      throw new Error('Task status not found in your organization');
    }
  }

  return sequelize.transaction(async (t: Transaction) => {
    const fieldChanges: FieldChange[] = [];

    if (data.title !== undefined && data.title !== task.title) {
      fieldChanges.push({ field: 'title', old: task.title, new: data.title });
    }
    if (data.description !== undefined && data.description !== task.description) {
      fieldChanges.push({ field: 'description', old: task.description, new: data.description });
    }
    if (data.priority !== undefined && data.priority !== task.priority) {
      fieldChanges.push({ field: 'priority', old: task.priority, new: data.priority });
      await createActivityLog(
        organizationId, task.id, userId, TaskActivityAction.PRIORITY_CHANGED,
        { field: 'priority', old: task.priority, new: data.priority },
        t,
      );
    }
    if (data.deadline !== undefined && data.deadline !== task.deadline) {
      fieldChanges.push({ field: 'deadline', old: task.deadline, new: data.deadline });
    }
    if (data.departmentId !== undefined && data.departmentId !== task.departmentId) {
      fieldChanges.push({ field: 'departmentId', old: task.departmentId, new: data.departmentId });
    }
    if (data.statusId !== undefined && data.statusId !== task.statusId) {
      fieldChanges.push({ field: 'statusId', old: task.statusId, new: data.statusId });
      await createActivityLog(
        organizationId, task.id, userId, TaskActivityAction.STATUS_CHANGED,
        { field: 'statusId', old: task.statusId, new: data.statusId },
        t,
      );
    }
    if (data.progress !== undefined && data.progress !== task.progress) {
      fieldChanges.push({ field: 'progress', old: task.progress, new: data.progress });
    }
    if (data.assigneeId !== undefined && data.assigneeId !== task.assigneeId) {
      fieldChanges.push({ field: 'assigneeId', old: task.assigneeId, new: data.assigneeId });
      await createActivityLog(
        organizationId, task.id, userId, TaskActivityAction.OWNER_CHANGED,
        { field: 'assigneeId', old: task.assigneeId, new: data.assigneeId },
        t,
      );
    }
    if (data.estimatedHours !== undefined && data.estimatedHours !== task.estimatedHours) {
      fieldChanges.push({ field: 'estimatedHours', old: task.estimatedHours, new: data.estimatedHours });
    }
    if (data.actualHours !== undefined && data.actualHours !== task.actualHours) {
      fieldChanges.push({ field: 'actualHours', old: task.actualHours, new: data.actualHours });
    }

    if (fieldChanges.length > 0) {
      await createActivityLog(organizationId, task.id, userId, TaskActivityAction.UPDATED, { changes: fieldChanges }, t);
    }

    if (data.assigneeId !== undefined && data.assigneeId !== null) {
      await ensureTaskMember(organizationId, task.id, data.assigneeId, t);
    }

    await task.update({ ...data, updatedBy: userId }, { transaction: t });

    return task;
  });
}

export async function deleteTask(
  userRole: TaskAccessContext['userRole'],
  userId: number,
  organizationId: string,
  taskId: string,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canDeleteTask(ctx)) {
    throw new Error('Forbidden');
  }

  return sequelize.transaction(async (t: Transaction) => {
    await ctx.task!.destroy({ transaction: t });
  });
}
