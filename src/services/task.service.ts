import { Op, Transaction, ProjectionAlias } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { Department } from '../models/department.model';
import { User } from '../models/user.model';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { TaskMember } from '../models/task-member.model';
import { Role, TaskActivityAction, TaskPriority } from '../types';
import {
  TaskAuthorizationService,
  TaskAccessContext,
  TaskPermissions,
  ProjectMemberRole,
} from './task-authorization.service';
import { createActivityLog, ensureTaskMember, handOverSubtasks, resolveTaskStatus } from './task-activity.service';
import { statusAfterAssignment } from './task-status.service';
import { recordActivity } from './activity-event.service';
import * as taskReviewService from './task-review.service';
import { canAssignTo } from './user.service';
import { effectiveTaskProgress } from './task-progress.service';
import {
  notifyTaskAssigned,
  deletionFacts,
  notifyAssignmentRemoved,
  notifyTaskDeleted,
  notifyTaskEdited,
  snapshotOf,
} from './task-notifications.service';
import { addAssigneeToTeam } from './project-member.service';
import { destroyTasksWithDependents, removeStoredFiles } from './task-deletion.service';
import { STATUS_REVIEW_BLOCKED, startWorkRefusal } from './task-status-rules';
import {
  assertParentCoversSubtasks,
  assertSubtaskWithinParent,
  lockProjectForDeadlines,
  sameDay,
} from './subtask-deadline-rules';
import { assertCompletionAllowed, assertStatusChangeAllowed, lockTaskForStatus } from './task-status-guard.service';
import { tasksNeedingRevision } from './task-revision-state';
import { assertStillAssignee } from './assignment-guard';
import { lockOpenProject } from './project-lock';
import { OrganizationSetting } from '../models/organization.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { dateIn } from './deadline-reminder-rules';
import { CountedTask, countTasks, finishedLate, needsRevision } from './task-list-rules';
import { DeadlineOrder, HierarchyTask, TaskFamily, buildTaskFamilies } from './task-hierarchy';
import {
  SubtaskScope,
  onlyOpenSubtasks,
  openParentClauses,
  openSubtaskClauses,
  openSubtaskTotals,
  subtaskScope,
} from './task-visibility';
import { completedStatusIds, projectStateFrom } from './project-state';

const taskAuthorization = new TaskAuthorizationService();

interface TaskListQuery {
  page?: number;
  limit?: number;
  search?: string;
  type?: 'ALL' | 'TASK' | 'SUBTASK';
  statusId?: string;
  priority?: string;
  departmentId?: number;
  assigneeId?: number;
}

interface GlobalTaskListQuery {
  /** The page's tab. */
  completion?: 'ongoing' | 'completed';
  /** Work a review sent back. */
  workflow?: 'revision';
  /** With type ALL: parents with their matching subtasks under them, paged by family. */
  view?: 'hierarchy';
  page?: number;
  limit?: number;
  search?: string;
  projectId?: string;
  type?: 'ALL' | 'TASK' | 'SUBTASK';
  statusId?: string;
  priority?: string;
  departmentId?: number;
  assigneeId?: number;
  dueDate?: string;
  overdue?: boolean;
  /** Only the tasks this viewer must review or send back now. */
  needsMyReview?: boolean;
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
  { model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'color', 'isCompleted'] },
];

// Tasks of a deleted project are not listed: the required join drops them (Project is paranoid).
const ACTIVE_PROJECT_JOIN = [{ model: Project, as: 'project', required: true, attributes: [] }];

const GLOBAL_TASK_LIST_INCLUDE = [
  ...TASK_LIST_INCLUDE,
  {
    model: Project,
    as: 'project',
    required: true,
    attributes: ['id', 'name', 'managerId', 'status', 'statusId', 'archivedAt'],
  },
];

const TASK_LIST_COUNTS: ProjectionAlias[] = [
  [sequelize.literal('(SELECT COUNT(*)::int FROM "tasks" "sub" WHERE "sub"."parentTaskId" = "Task"."id")'), 'subtaskCount'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "tasks" "sub" JOIN "task_statuses" "ts" ON "ts"."id" = "sub"."statusId" WHERE "sub"."parentTaskId" = "Task"."id" AND "ts"."isCompleted" = true)'), 'completedSubtasks'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_attachments" WHERE "task_attachments"."taskId" = "Task"."id")'), 'attachmentsCount'],
  [sequelize.literal('(SELECT COUNT(*)::int FROM "task_comments" WHERE "task_comments"."taskId" = "Task"."id")'), 'commentsCount'],
];


function applyTypeFilter(where: any, type?: 'ALL' | 'TASK' | 'SUBTASK'): void {
  if (type === 'SUBTASK') {
    where.taskType = 'SUBTASK';
    where.parentTaskId = { [Op.ne]: null };
  } else if (type === 'ALL') {
    // No filtering: both top-level Tasks and Subtasks are returned.
    delete where.parentTaskId;
    delete where.taskType;
  } else {
    // Default (type=TASK or omitted): only top-level tasks.
    where.taskType = 'TASK';
    where.parentTaskId = null;
  }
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
  applyTypeFilter(where, query.type);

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

  // Opening a project does not open every subtask in it.
  const scope = await subtaskScope(userRole, userId, organizationId);
  const openWhere = onlyOpenSubtasks(where, scope);

  const rows = await Task.findAll({
    where: openWhere,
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

  const count = await Task.count({ where: openWhere });
  const revisions = await tasksNeedingRevision(
    organizationId,
    rows.map((row) => ({ id: row.id, statusName: (row.toJSON() as any).taskStatus?.name })),
  );

  const tasks = rows.map((task) => {
    const t = task.toJSON() as any;
    return {
      needsRevision: revisions.has(t.id),
      id: t.id,
      title: t.title,
      description: t.description,
      priority: t.priority,
      progress: effectiveTaskProgress({
        subtaskCount: Number(t.subtaskCount) || 0,
        completedSubtasks: Number(t.completedSubtasks) || 0,
        progress: Number(t.progress) || 0,
        isCompleted: t.taskStatus?.isCompleted === true,
      }),
      deadline: t.deadline,
      estimatedHours: t.estimatedHours,
      actualHours: t.actualHours,
      statusId: t.statusId,
      taskType: t.taskType,
      parentTaskId: t.parentTaskId,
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

  // Which of the tasks under review wait on this viewer, by the rules the approve and reject endpoints enforce.
  const underReview = rows.filter(
    (row) => String((row.toJSON() as any).taskStatus?.name ?? '').toLowerCase() === 'under review',
  );
  const decidable = underReview.length
    ? await (await import('./approval-eligibility')).decidableTaskReviews(userRole, userId, organizationId, underReview)
    : new Set<string>();
  const { cachedReviewObligations } = await import('./approval-obligations');
  const review = await cachedReviewObligations(userRole, userId, organizationId);
  const listed = tasks.map((task) => ({
    ...task,
    canDecideReview: decidable.has(task.id),
    designApproval: review.designApprovalsByTask[task.id] ?? null,
  }));

  return {
    tasks: scope ? await withOpenSubtaskCounts(organizationId, listed, scope) : listed,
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
    progress: effectiveTaskProgress({
      subtaskCount: Number(t.subtaskCount) || 0,
      completedSubtasks: Number(t.completedSubtasks) || 0,
      progress: Number(t.progress) || 0,
      isCompleted: t.taskStatus?.isCompleted === true,
    }),
    deadline: t.deadline,
    estimatedHours: t.estimatedHours,
    actualHours: t.actualHours,
    statusId: t.statusId,
    projectId: t.projectId,
    taskType: t.taskType,
    parentTaskId: t.parentTaskId,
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

async function getTaskMemberTaskIds(userId: number): Promise<string[]> {
  const rows = await TaskMember.findAll({
    where: { userId },
    attributes: ['taskId'],
  });
  return rows.map((row) => row.taskId);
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

  const completedIds = await completedStatusIds(organizationId);

  const taskIds = rows.map((task) => task.id);
  const memberTaskRows = await TaskMember.findAll({
    where: { userId, taskId: { [Op.in]: taskIds } },
    attributes: ['taskId'],
  });
  const memberTaskSet = new Set(memberTaskRows.map((row) => row.taskId));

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
      isTaskMember: memberTaskSet.has(task.id),
      isAssignee: task.assigneeId === userId,
      projectCompleted: !!project && projectStateFrom(project, completedIds).completed,
      projectArchived: !!project && projectStateFrom(project, completedIds).archived,
    };
    permissions.set(task.id, taskAuthorization.getPermissions(ctx));
  }

  return permissions;
}

/** "Today", or the day of a moment, as the organization sees it. Deadlines are plain dates. */
async function organizationDate(organizationId: string, at: Date = new Date()): Promise<string> {
  const organization = await OrganizationSetting.findByPk(organizationId, { attributes: ['timezone'] });
  return dateIn(organization?.timezone || 'Asia/Kolkata', at);
}

async function completedTaskStatusIds(organizationId: string): Promise<string[]> {
  const rows = await TaskStatus.findAll({ where: { organizationId, isCompleted: true }, attributes: ['id'] });
  return rows.map((row) => row.id);
}

/** Counts every task the viewer's filters match, and names those a review sent back. */
async function taskListCounts(organizationId: string, where: any, today: string) {
  const rows = await Task.findAll({
    where,
    attributes: ['id', 'deadline'],
    include: [
      ...ACTIVE_PROJECT_JOIN,
      {
        model: TaskStatus,
        as: 'taskStatus',
        required: true,
        attributes: ['id', 'name', 'color', 'isCompleted', 'sortOrder'],
      },
    ],
  });
  const counted: CountedTask[] = rows.map((row) => {
    const json = row.toJSON() as any;
    return { id: json.id, deadline: json.deadline ? String(json.deadline) : null, status: json.taskStatus };
  });
  const returned = await tasksNeedingRevision(
    organizationId,
    counted.filter((t) => !t.status.isCompleted).map((t) => ({ id: t.id, statusName: t.status.name })),
  );
  return {
    counts: countTasks(counted, returned, today),
    returnedIds: counted.filter((t) => needsRevision(t, returned)).map((t) => t.id),
  };
}

/** Which of these completed tasks were finished after their deadline, going by their recorded completion. */
async function lateCompletions(organizationId: string, rows: Task[]): Promise<Set<string>> {
  const done = rows
    .map((row) => row.toJSON() as any)
    .filter((t) => t.taskStatus?.isCompleted && t.deadline);
  if (done.length === 0) return new Set();
  const logs = await TaskActivityLog.findAll({
    where: { organizationId, action: TaskActivityAction.COMPLETED, taskId: { [Op.in]: done.map((t) => t.id) } },
    attributes: ['taskId', 'createdAt'],
    order: [['createdAt', 'ASC']],
  });
  const finishedAt = new Map(logs.map((log) => [log.taskId, log.createdAt]));
  const late = new Set<string>();
  for (const task of done) {
    const at = finishedAt.get(task.id);
    // Without a recorded completion there is no date to judge by, so nothing is claimed.
    if (at && finishedLate(await organizationDate(organizationId, at), String(task.deadline))) late.add(task.id);
  }
  return late;
}

/**
 * Replaces each parent's subtask counts with those of the subtasks the person may open. Its progress, worked out from
 * every subtask before this, is left as it is.
 */
async function withOpenSubtaskCounts(
  organizationId: string,
  tasks: Array<Record<string, unknown>>,
  scope: SubtaskScope,
): Promise<Array<Record<string, unknown>>> {
  const parentIds = tasks.filter((t) => !t.parentTaskId && Number(t.subtaskCount) > 0).map((t) => t.id as string);
  const totals = await openSubtaskTotals(organizationId, parentIds, scope);
  return tasks.map((task) => {
    if (task.parentTaskId) return task;
    const open = totals.get(task.id as string) ?? { total: 0, completed: 0 };
    return { ...task, subtaskCount: open.total, completedSubtasks: open.completed };
  });
}

const HIERARCHY_ATTRIBUTES = ['id', 'parentTaskId', 'deadline', 'createdAt'];

const toHierarchyTask = (row: Task): HierarchyTask => ({
  id: row.id,
  parentTaskId: row.parentTaskId,
  deadline: row.deadline ? String(row.deadline).slice(0, 10) : null,
  createdAt: row.createdAt,
});

/**
 * Every family matching the filters, in list order, with a fixed number of queries.
 *
 * `completedOfOngoing` is given for the Ongoing tab: the query for completed subtasks that match the other filters.
 * Those whose parent is ongoing are listed under it, so that expanding it shows the whole of the work.
 */
async function matchingFamilies(
  organizationId: string,
  where: any,
  parentClauses: any[] | null,
  order: DeadlineOrder,
  completedOfOngoing: { where: any; completedStatusIds: string[] } | null,
): Promise<TaskFamily[]> {
  const find = (taskWhere: any) =>
    Task.findAll({ where: taskWhere, attributes: HIERARCHY_ATTRIBUTES, include: ACTIVE_PROJECT_JOIN });
  const matched = (await find(where)).map(toHierarchyTask);
  const finished = completedOfOngoing ? (await find(completedOfOngoing.where)).map(toHierarchyTask) : [];

  const listed = new Set(matched.map((t) => t.id));
  const missing = [
    ...new Set(
      [...matched, ...finished].map((t) => t.parentTaskId).filter((id): id is string => !!id && !listed.has(id)),
    ),
  ];
  const parentRows =
    missing.length === 0
      ? []
      : await Task.findAll({
          where: {
            organizationId,
            id: { [Op.in]: missing },
            parentTaskId: null,
            ...(parentClauses ? { [Op.or]: parentClauses } : {}),
          },
          attributes: [...HIERARCHY_ATTRIBUTES, 'statusId'],
          include: ACTIVE_PROJECT_JOIN,
        });

  // A parent matched in the Ongoing tab is ongoing; one brought in from outside the matches may not be.
  const ongoing = new Set(matched.filter((t) => !t.parentTaskId).map((t) => t.id));
  for (const row of parentRows) {
    if (!completedOfOngoing?.completedStatusIds.includes(row.statusId)) ongoing.add(row.id);
  }
  const shownFinished = finished.filter((t) => !!t.parentTaskId && ongoing.has(t.parentTaskId));

  return buildTaskFamilies(matched, parentRows.map(toHierarchyTask), order, shownFinished);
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
  if (query.type !== 'ALL' && query.type !== 'SUBTASK') {
    where.parentTaskId = null;
    where.taskType = 'TASK';
  }
  if (query.type === 'SUBTASK') {
    where.taskType = 'SUBTASK';
    where.parentTaskId = { [Op.ne]: null };
  }

  // Null for organization-wide access, which may open every task.
  const scope = await subtaskScope(userRole, userId, organizationId);

  if (accessibleProjectIds === null) {
    // Organization-wide access (OWNER/ADMIN): no project restriction.
    if (query.projectId) {
      where.projectId = query.projectId;
    }
  } else {
    // Scoped access: project membership OR assigned to user OR a task member.
    const accessOr: any[] = [
      { projectId: { [Op.in]: accessibleProjectIds } },
      { assigneeId: userId },
    ];
    const memberTaskIds = await getTaskMemberTaskIds(userId);
    if (memberTaskIds.length > 0) {
      accessOr.push({ id: { [Op.in]: memberTaskIds } });
    }
    // Whoever handed out a subtask, or created one nobody holds, may open it wherever its project is.
    accessOr.push(
      { assignedBy: userId, parentTaskId: { [Op.ne]: null } },
      { assigneeId: null, createdBy: userId, parentTaskId: { [Op.ne]: null } },
    );
    const andClauses: any[] = [];
    if (query.projectId) {
      andClauses.push({ projectId: query.projectId });
    }
    andClauses.push({ [Op.or]: accessOr });
    // Never list a subtask the person could not open.
    if (scope) andClauses.push({ [Op.or]: openSubtaskClauses(scope) });
    where[Op.and] = andClauses;
  }

  if (query.search) {
    where[Op.or] = [
      { title: { [Op.iLike]: `%${query.search}%` } },
      { description: { [Op.iLike]: `%${query.search}%` } },
    ];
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
    // Overdue means unfinished: a completed task is not overdue, whatever its progress says.
    where.deadline = { [Op.lt]: await organizationDate(organizationId) };
    where.statusId = { [Op.notIn]: await completedTaskStatusIds(organizationId) };
  }

  const countWhere = { ...where };

  // The review filter narrows the list only: the tab counts above still cover everything the other filters match.
  if (query.needsMyReview) {
    const { cachedReviewObligations } = await import('./approval-obligations');
    const review = await cachedReviewObligations(userRole, userId, organizationId);
    where[Op.and] = [
      ...(where[Op.and] ?? []),
      { id: { [Op.in]: review.taskReviewItems.map((item) => item.id) } },
    ];
  }

  if (query.statusId) {
    where[Op.and] = [...(where[Op.and] ?? []), { statusId: query.statusId }];
  }

  // The tab and status choice narrow the list, not the counts, which cover everything the other filters match.
  const today = await organizationDate(organizationId);
  const { counts, returnedIds } = await taskListCounts(organizationId, countWhere, today);

  if (query.completion || query.workflow === 'revision') {
    const narrowing: any[] = [...(where[Op.and] ?? [])];
    if (query.completion) {
      const completedIds = await completedTaskStatusIds(organizationId);
      narrowing.push({ statusId: { [query.completion === 'completed' ? Op.in : Op.notIn]: completedIds } });
    }
    if (query.workflow === 'revision') {
      narrowing.push({ id: { [Op.in]: returnedIds } });
    } else if (query.statusId && returnedIds.length > 0) {
      // Returned work is listed under Revision Required, not under the status it is stored with.
      narrowing.push({ id: { [Op.notIn]: returnedIds } });
    }
    where[Op.and] = narrowing;
  }

  const order: DeadlineOrder = query.completion === 'completed' ? 'DESC' : 'ASC';
  // In the hierarchy a page is a number of families, so the rows to load are chosen first.
  const hierarchy = query.type === 'ALL' && query.view === 'hierarchy';
  // In Ongoing, an ongoing parent shows its completed subtasks too. A status filter asks for particular work only.
  let completedOfOngoing: { where: any; completedStatusIds: string[] } | null = null;
  if (hierarchy && query.completion === 'ongoing' && !query.statusId && !query.workflow) {
    const completedIds = await completedTaskStatusIds(organizationId);
    completedOfOngoing = {
      completedStatusIds: completedIds,
      where: {
        ...countWhere,
        [Op.and]: [
          ...(countWhere[Op.and] ?? []),
          { parentTaskId: { [Op.ne]: null } },
          { statusId: { [Op.in]: completedIds } },
        ],
      },
    };
  }
  const families = hierarchy
    ? await matchingFamilies(
        organizationId,
        where,
        scope ? openParentClauses(scope) : null,
        order,
        completedOfOngoing,
      )
    : [];
  const pageFamilies = families.slice(offset, offset + limit);

  const rows = await Task.findAll({
    ...(hierarchy
      ? {
          where: {
            organizationId,
            id: { [Op.in]: pageFamilies.flatMap((f) => [f.rootId, ...f.childIds]) },
          },
        }
      : { where, limit, offset }),
    order: [
      ['deadline', order],
      ['createdAt', 'DESC'],
    ],
    attributes: { include: TASK_LIST_COUNTS },
    include: GLOBAL_TASK_LIST_INCLUDE,
    subQuery: false,
  });

  const count = hierarchy ? families.length : await Task.count({ where, include: ACTIVE_PROJECT_JOIN });
  const late = await lateCompletions(organizationId, rows);

  const permissionsByTask = await resolveListPermissions(
    rows,
    userRole,
    userId,
    organizationId,
    accessibleProjectIds,
  );

  const revisions = await tasksNeedingRevision(
    organizationId,
    rows.map((row) => ({ id: row.id, statusName: (row.toJSON() as any).taskStatus?.name })),
  );
  // What this viewer must decide: the same obligations the sidebar counts, so the marks and the count always agree.
  const { cachedReviewObligations } = await import('./approval-obligations');
  const { timingOf } = await import('./approval-obligation-rules');
  const review = await cachedReviewObligations(userRole, userId, organizationId);
  // Whether a row can be decided is checked now for the rows on this page, not read from the cache. Only work that is
  // under review can be decided: the viewer's authority alone never marks a task (an Assigned task awaits no one).
  const { decidableTaskReviews } = await import('./approval-eligibility');
  const underReview = rows.filter(
    (row) => String((row.toJSON() as any).taskStatus?.name ?? '').trim().toLowerCase() === 'under review',
  );
  const reviewable = await decidableTaskReviews(userRole, userId, organizationId, underReview);
  const tasks = rows.map((task) => ({
    ...mapTaskListItem(task, permissionsByTask.get(task.id)!),
    needsRevision: revisions.has(task.id),
    completedLate: late.has(task.id),
    // A review this viewer may decide now, and how many subtasks under this task are waiting for them.
    canDecideReview: reviewable.has(task.id),
    // The task's deadline against the organization's today: overdue, due today, later or none. Approvals have no deadline.
    reviewTiming: reviewable.has(task.id) ? timingOf(task.deadline, review.today) : null,
    subtasksAwaitingReview: review.subtasksWaitingByParent[task.id] ?? 0,
    // A design this viewer must decide on this task, when there is one; the row opens that design, not the task review.
    designApproval: review.designApprovalsByTask[task.id] ?? null,
  }));

  let listed: Array<Record<string, unknown>> = tasks;
  if (!hierarchy && scope) {
    listed = await withOpenSubtaskCounts(organizationId, tasks as Array<Record<string, unknown>>, scope);
  }
  if (hierarchy) {
    const byId = new Map(tasks.map((t) => [(t as Record<string, unknown>).id as string, t as Record<string, unknown>]));
    const totals = await openSubtaskTotals(
      organizationId,
      pageFamilies.map((f) => f.rootId).filter((id) => byId.get(id)?.parentTaskId === null),
      scope,
    );
    listed = pageFamilies
      .filter((family) => byId.has(family.rootId))
      .map((family) => {
        const openSubtasks = totals.get(family.rootId) ?? { total: 0, completed: 0 };
        return {
          ...byId.get(family.rootId)!,
          // The counts beside a parent cover only subtasks this person may open.
          subtaskCount: openSubtasks.total,
          completedSubtasks: openSubtasks.completed,
          isContext: family.isContext,
          children: family.childIds
            .map((id) => {
              const child = byId.get(id);
              return child && family.outsideTabIds.includes(id) ? { ...child, outsideTab: true } : child;
            })
            .filter(Boolean),
        };
      });
  }

  return {
    counts,
    tasks: listed,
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
  return taskReviewService.getTaskReviewPage(userRole, userId, organizationId, taskId);
}

export async function createTask(
  userRole: TaskAccessContext['userRole'],
  userId: number,
  organizationId: string,
  projectId: string,
  data: CreateTaskInput,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, projectId });

  if (!taskAuthorization.holdsTaskCreationRight(ctx)) {
    throw new Error('Forbidden');
  }
  taskAuthorization.assertProjectTakesNewTasks(ctx);

  // Tasks inherit their Department from their Project.
  const departmentId = ctx.project?.departmentId ?? null;

  if (data.assigneeId) {
    const assignee = await User.findOne({
      where: { id: data.assigneeId, organizationId, status: 'ACTIVE' },
    });
    if (!assignee || !(await canAssignTo(organizationId, userId, userRole, data.assigneeId))) {
      throw new Error('Assignee not found in your organization');
    }
  }

  let statusId = await resolveTaskStatus(organizationId, data.statusId);
  if (data.statusId) {
    const chosen = await TaskStatus.findOne({ where: { id: statusId, organizationId } });
    const name = chosen?.name.trim().toLowerCase();
    if (name === 'under review' || name === 'revision required') {
      throw new Error(STATUS_REVIEW_BLOCKED);
    }
    if (chosen?.isCompleted && userRole !== Role.OWNER) {
      throw new Error(STATUS_COMPLETE_BLOCKED);
    }
  }
  // A new task that already has an assignee starts as Assigned rather than Pending.
  if (data.assigneeId && !data.statusId) {
    statusId = (await statusAfterAssignment(organizationId, statusId, data.assigneeId)) ?? statusId;
  }

  const created = await sequelize.transaction(async (t: Transaction) => {
    await lockOpenProject(organizationId, projectId, t, { newTask: true });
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
        assignedBy: data.assigneeId ? userId : null,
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

  // Sent once the task is saved, so the notification can find it.
  if (data.assigneeId) {
    void notifyTaskAssigned(organizationId, created.id, data.assigneeId, userId);
    void addAssigneeToTeam(organizationId, projectId, data.assigneeId, userId);
  }
  return created;
}

export const DEADLINE_REQUIRED = 'Deadline is required';
export const STATUS_COMPLETE_BLOCKED = 'Only the Owner can mark a task Completed directly. Submit it for review instead.';
export { STATUS_REVIEW_BLOCKED };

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
    const assignee = await User.findOne({
      where: { id: data.assigneeId, organizationId, status: 'ACTIVE' },
    });
    const changed = data.assigneeId !== task.assigneeId;
    if (!assignee || (changed && !(await canAssignTo(organizationId, userId, userRole, data.assigneeId)))) {
      throw new Error('Assignee not found in your organization');
    }
  }

  if (data.statusId !== undefined) {
    const status = await TaskStatus.findOne({ where: { id: data.statusId, organizationId } });
    if (!status) {
      throw new Error('Task status not found in your organization');
    }
    // Review and completion go through Submit / Approve / Ask for revision, so nobody skips
    // approval by editing the status. The Owner, as the final approver, may close a task directly.
    if (data.statusId !== task.statusId) {
      const name = status.name.trim().toLowerCase();
      if (status.isCompleted && userRole !== Role.OWNER) {
        throw new Error(STATUS_COMPLETE_BLOCKED);
      }
      if (name === 'under review' || name === 'revision required') {
        throw new Error(STATUS_REVIEW_BLOCKED);
      }
    }
  }

  const statusChosen = data.statusId !== undefined;

  // Assigning someone moves a Pending task to Assigned (and unassigning moves it back),
  // unless the same change also sets a status itself.
  if (data.assigneeId !== undefined && data.assigneeId !== task.assigneeId && data.statusId === undefined) {
    const autoStatus = await statusAfterAssignment(organizationId, task.statusId, data.assigneeId);
    if (autoStatus) data = { ...data, statusId: autoStatus };
  }

  // A task's due date can be changed but not removed. Older tasks that never had one still save.
  if (data.deadline !== undefined && !data.deadline && task.deadline) {
    throw new Error(DEADLINE_REQUIRED);
  }

  const before = snapshotOf(task);
  const previousAssigneeId = task.assigneeId;

  const updated = await sequelize.transaction(async (t: Transaction) => {
    // A changed due date keeps the subtask and parent invariant. The project is locked first, then the parent, then the
    // child, the same order every deadline write takes. A subtask must fit under its parent; a parent may not move before
    // one of its subtasks, and its subtasks are never shortened to fit.
    if (data.deadline !== undefined && !sameDay(data.deadline, task.deadline)) {
      await lockProjectForDeadlines(organizationId, task.projectId, t);
      if (task.parentTaskId) {
        await assertSubtaskWithinParent(organizationId, task.parentTaskId, data.deadline, t);
      } else {
        await assertParentCoversSubtasks(organizationId, task.id, data.deadline, t);
      }
    }
    // Status and completion follow the review rules for everyone, the Owner included: review is left only by
    // approving or asking for a revision, and work that needs approval is completed only by approving it.
    const statusRequested = data.statusId !== undefined && data.statusId !== task.statusId;
    const finishing = data.progress !== undefined && data.progress >= 100 && task.progress < 100;
    if (statusRequested || finishing) {
      await lockOpenProject(organizationId, task.projectId, t);
      const locked = await lockTaskForStatus(organizationId, task.id, t);
      if (locked.statusId !== task.statusId) {
        throw new Error('The task changed while you were deciding. Reload and try again.');
      }
      if (statusRequested) {
        // The review and completion rules speak first, so their messages stay the same; then beginning work is the assignee's act.
        await assertStatusChangeAllowed(organizationId, locked, data.statusId as string, t);
        const currentStatus = await TaskStatus.findOne({ where: { id: task.statusId, organizationId }, transaction: t });
        const requested = await TaskStatus.findOne({ where: { id: data.statusId as string, organizationId }, transaction: t });
        if (
          startWorkRefusal({
            isAssignee: ctx.isAssignee,
            currentName: currentStatus?.name,
            targetName: requested?.name ?? '',
          })
        ) {
          throw new Error('Forbidden');
        }
      }
      if (finishing) {
        await assertCompletionAllowed(organizationId, locked, t);
      }
    }

    // Whoever holds the task now decides: the person it was just taken from may no longer change it, and two reassignments
    // made at once do not overwrite each other.
    const held = await lockTaskForStatus(organizationId, task.id, t);
    assertStillAssignee(ctx, held, (c) => taskAuthorization.canEditTask(c));
    if (data.assigneeId !== undefined && held.assigneeId !== task.assigneeId) {
      throw new Error('The task changed while you were deciding. Reload and try again.');
    }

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

    // The previous assignee keeps only what their project membership gives everyone, and their own contributions.
    if (data.assigneeId !== undefined && data.assigneeId !== previousAssigneeId && previousAssigneeId) {
      await TaskMember.destroy({ where: { taskId: task.id, userId: previousAssigneeId }, transaction: t });
    }
    if (data.assigneeId !== undefined && data.assigneeId !== null) {
      await ensureTaskMember(organizationId, task.id, data.assigneeId, t);
    }

    const assignerChange =
      data.assigneeId !== undefined && data.assigneeId !== task.assigneeId
        ? { assignedBy: data.assigneeId ? userId : null }
        : {};
    await task.update({ ...data, ...assignerChange, updatedBy: userId }, { transaction: t });
    if (data.assigneeId !== undefined) await handOverSubtasks(task, previousAssigneeId ?? null, data.assigneeId, t);

    return task;
  });

  // Nothing is sent, and nobody joins the team, unless the change was saved.
  const reassigned = data.assigneeId !== undefined && data.assigneeId !== previousAssigneeId;
  const newAssigneeId = reassigned ? data.assigneeId ?? null : null;
  if (newAssigneeId !== null) {
    void addAssigneeToTeam(organizationId, updated.projectId, newAssigneeId, userId).finally(() =>
      notifyTaskAssigned(organizationId, updated.id, newAssigneeId, userId),
    );
  }
  if (reassigned && previousAssigneeId) {
    void notifyAssignmentRemoved(organizationId, updated.id, previousAssigneeId, userId);
  }
  void notifyTaskEdited(organizationId, updated.id, userId, before, snapshotOf(updated), {
    statusChosen,
    except: newAssigneeId !== null ? [newAssigneeId] : [],
  });
  return updated;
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

  const task = ctx.task!;
  const deleted = await deletionFacts(organizationId, task.id);
  const storageKeys = await sequelize.transaction(async (t: Transaction) =>
    destroyTasksWithDependents(t, organizationId, [task.id]),
  );
  void notifyTaskDeleted(organizationId, userId, deleted);
  await removeStoredFiles(organizationId, storageKeys);
  // Deleting removes the task's history with it, so the deletion itself is kept in the activity log.
  void recordActivity({
    organizationId,
    userId,
    action: 'TASK_DELETED',
    projectId: task.projectId,
    subject: task.title,
    // Marked so that a deleted subtask's title is shown only to those who could have opened it.
    details: {
      taskId: task.id,
      assigneeId: task.assigneeId,
      ...(task.parentTaskId ? { isSubtask: true, assignedBy: task.assignedBy } : {}),
    },
  });
}
