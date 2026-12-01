import { Op, literal, ProjectionAlias } from 'sequelize';
import { User } from '../models/user.model';
import { Project } from '../models/project.model';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { Department } from '../models/department.model';
import { ProjectStatus } from '../models/project-status.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import {
  Role,
  ProjectStatus as ProjectStatusEnum,
  ProjectPriority,
  TaskPriority,
  TaskType,
} from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { cachedReviewObligations } from './approval-obligations';
import { orderObligations, timingOf } from './approval-obligation-rules';
import {
  progressFromUnits,
  effectiveTaskProgress,
  unitTotalsFromTask,
} from './task-progress.service';
import { hiddenHistoryIds, mayOpenSubtask, subtaskScope } from './task-visibility';

const taskAuthorization = new TaskAuthorizationService();

const USER_ATTRS = ['id', 'name', 'email', 'avatar'];

const TASK_COUNT_ATTRIBUTES: ProjectionAlias[] = [
  [
    literal(
      '(SELECT COUNT(*)::int FROM "tasks" "sub" WHERE "sub"."parentTaskId" = "Task"."id")',
    ),
    'subtaskCount',
  ],
  [
    literal(
      '(SELECT COUNT(*)::int FROM "tasks" "sub" JOIN "task_statuses" "ts" ON "ts"."id" = "sub"."statusId" WHERE "sub"."parentTaskId" = "Task"."id" AND "ts"."isCompleted" = true)',
    ),
    'completedSubtasks',
  ],
  [
    literal(
      '(SELECT COUNT(*)::int FROM "task_attachments" WHERE "task_attachments"."taskId" = "Task"."id")',
    ),
    'attachmentsCount',
  ],
];

const PROJECT_INCLUDES = [
  { model: User, as: 'manager', attributes: ['id', 'name', 'email', 'avatar'] },
  { model: Department, as: 'department', attributes: ['id', 'name'] },
  {
    model: ProjectStatus,
    as: 'projectStatus',
    attributes: ['id', 'name', 'color', 'isCompleted', 'isArchived'],
  },
];

/** Date helpers. All deadline literals are DATEONLY strings (YYYY-MM-DD). */
function toLocalDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function localDateShifted(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return toLocalDateString(d);
}

function daysUntil(deadline: string, today: string): number {
  const [y, m, d] = today.split('-').map(Number);
  const target = new Date(`${deadline}T00:00:00Z`).getTime();
  const start = Date.UTC(y, m - 1, d);
  return Math.round((target - start) / 86400000);
}

function isCompletedTask(t: any): boolean {
  return t.taskStatus?.isCompleted === true || Number(t.progress) >= 100;
}

function isCompletedProject(p: any): boolean {
  return (
    p.status === ProjectStatusEnum.COMPLETED ||
    p.projectStatus?.isCompleted === true ||
    !!p.actualCompletionDate
  );
}

function unitsForProjectRows(rows: Task[]): Array<{ total: number; completed: number }> {
  return rows
    .filter((row) => row.parentTaskId === null && row.taskType === TaskType.TASK)
    .map((row) =>
      unitTotalsFromTask({
        subtaskCount: Number((row as any).subtaskCount) || 0,
        completedSubtasks: Number((row as any).completedSubtasks) || 0,
        progress: Number(row.progress) || 0,
        isCompleted: row.taskStatus?.isCompleted === true,
      }),
    );
}

function attachmentsForProject(projectId: string, tasks: Task[]): number {
  return tasks
    .filter((t) => t.projectId === projectId)
    .reduce((sum, t) => sum + (Number((t as any).attachmentsCount) || 0), 0);
}

export async function getDashboard(
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<Record<string, unknown>> {
  const memberScope = await taskAuthorization.resolveGlobalAccess(
    userRole,
    userId,
    organizationId,
  );
  // Someone given tasks in a project they aren't a member of still sees that project and those tasks.
  let projectScope = memberScope;
  if (memberScope !== null) {
    const assigned = await Task.findAll({
      where: { organizationId, assigneeId: userId },
      attributes: ['projectId'],
      group: ['projectId'],
      raw: true,
    });
    projectScope = [...new Set([...memberScope, ...assigned.map((t) => t.projectId)])];
  }

  const currentUser = await User.findByPk(userId, {
    attributes: ['id', 'name', 'firstName', 'lastName', 'email', 'avatar'],
  });

  const projectWhere: any = { organizationId, archivedAt: null };
  if (projectScope !== null) {
    projectWhere.id = { [Op.in]: projectScope };
  }

  const projects = await Project.findAll({
    where: projectWhere,
    include: PROJECT_INCLUDES,
    order: [['createdAt', 'DESC']],
  });

  const taskWhere: any = { organizationId };
  if (projectScope !== null) {
    taskWhere.projectId = { [Op.in]: projectScope };
  }

  const projectTasks = await Task.findAll({
    where: taskWhere,
    attributes: { include: TASK_COUNT_ATTRIBUTES },
    include: [
      { model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'color', 'isCompleted'] },
      {
        model: Project,
        as: 'project',
        attributes: [
          'id',
          'name',
          'status',
          'deadline',
          'actualCompletionDate',
          'archivedAt',
        ],
      },
    ],
  });

  // Subtasks the person may not open appear nowhere below: not in alerts, counts, deadlines or activity. Project
  // progress is unaffected, as it is worked out from top-level tasks.
  const subtasks = await subtaskScope(userRole, userId, organizationId);
  const tasks = projectTasks.filter((t) => mayOpenSubtask(subtasks, t));

  const tasksByProject = new Map<string, Task[]>();
  for (const task of tasks) {
    const list = tasksByProject.get(task.projectId) || [];
    list.push(task);
    tasksByProject.set(task.projectId, list);
  }

  const projectProgress = new Map<string, number>();
  for (const [projectId, rows] of tasksByProject) {
    projectProgress.set(projectId, progressFromUnits(unitsForProjectRows(rows)));
  }

  const today = toLocalDateString(new Date());

  const projectsByProgress = projects.map((p) => {
    const j = p.toJSON() as any;
    // Same rule as the project list: a project without a deadline is due on its end date.
    return { ...j, deadline: j.deadline ?? j.endDate ?? null, computedProgress: projectProgress.get(p.id) ?? 0 };
  });

  let delayedProjects = 0;
  let projectsDueToday = 0;
  const buildingProjectRows: Array<Record<string, unknown>> = [];
  const projectAlertCandidates: Array<Record<string, any>> = [];

  for (const p of projectsByProgress) {
    const completed = isCompletedProject(p);
    const files = attachmentsForProject(p.id, tasks);

    if (p.status === ProjectStatusEnum.DELAYED && !completed) {
      delayedProjects += 1;
    }

    let days: number | null = null;
    if (p.deadline) {
      days = daysUntil(p.deadline, today);
      if (!completed && days === 0) {
        projectsDueToday += 1;
      }
    }
    projectAlertCandidates.push({ project: p, completed, days, overdue: days !== null && days < 0 });

    buildingProjectRows.push({
      id: p.id,
      name: p.name,
      projectCode: p.projectCode,
      description: p.description,
      status: p.status,
      statusName: p.projectStatus?.name || null,
      statusColor: p.projectStatus?.color || null,
      priority: p.priority,
      manager: p.manager ? { id: p.manager.id, name: p.manager.name, email: p.manager.email } : null,
      department: p.department ? { id: p.department.id, name: p.department.name } : null,
      progress: p.computedProgress,
      deadline: p.deadline,
      startDate: p.startDate,
      endDate: p.endDate,
      actualCompletionDate: p.actualCompletionDate,
      files,
    });
  }

  // ---- Task level metrics (scoped to non-archived, non-completed projects) ----
  const liveProjectIds = new Set(
    projectsByProgress.filter((p) => !isCompletedProject(p)).map((p) => p.id),
  );

  let tasksDueToday = 0;
  let tasksOverdue = 0;
  let highPriorityOverdue = 0;
  let tasksInReview = 0;
  let highPriorityDeadlineSoon = 0;

  const overdueTaskAlerts: any[] = [];
  const soonTaskAlerts: any[] = [];
  const taskUnitRows: Array<{ total: number; completed: number }> = [];
  let completedWithDeadlineTotal = 0;
  let completedOnTimeTotal = 0;

  const taskRows = tasks.map((t) => {
    const j = t.toJSON() as any;
    const subtaskCount = Number(j.subtaskCount) || 0;
    const completedSubtasks = Number(j.completedSubtasks) || 0;
    const isCompleted = isCompletedTask(j);
    return {
      ...j,
      effectiveProgress: effectiveTaskProgress({
        subtaskCount,
        completedSubtasks,
        progress: Number(j.progress) || 0,
        isCompleted,
      }),
    };
  });

  for (const t of taskRows) {
    const completed = isCompletedTask(t);
    const inLiveProject = liveProjectIds.has(t.projectId);

    // Overall completion units (top-level tasks only; subtasks roll up into parents).
    if (t.parentTaskId === null && t.taskType === TaskType.TASK) {
      const subtaskCount = Number(t.subtaskCount) || 0;
      taskUnitRows.push({
        total: subtaskCount > 0 ? subtaskCount : 1,
        completed:
          subtaskCount > 0
            ? Math.min(Number(t.completedSubtasks) || 0, subtaskCount)
            : completed
              ? 1
              : 0,
      });
    }

    if (inLiveProject && t.deadline) {
      const days = daysUntil(t.deadline, today);
      const highPriority =
        t.priority === TaskPriority.HIGH || t.priority === TaskPriority.URGENT;

      if (!completed) {
        if (days === 0) {
          tasksDueToday += 1;
        }
        if (days < 0) {
          tasksOverdue += 1;
          if (highPriority) {
            highPriorityOverdue += 1;
            overdueTaskAlerts.push({
              id: `task-overdue-${t.id}`,
              projectId: t.projectId,
              projectName: t.project?.name || null,
              taskId: t.id,
              taskTitle: t.title,
            });
          }
        }
        if (highPriority && days >= 0 && days <= 2) {
          highPriorityDeadlineSoon += 1;
          soonTaskAlerts.push({
            id: `task-soon-${t.id}`,
            projectId: t.projectId,
            projectName: t.project?.name || null,
            taskId: t.id,
            taskTitle: t.title,
            days,
          });
        }
      }

      if (completed) {
        completedWithDeadlineTotal += 1;
        const completedOnTime = t.updatedAt
          ? toLocalDateString(new Date(t.updatedAt)) <= t.deadline
          : false;
        if (completedOnTime) completedOnTimeTotal += 1;
      }
    }

    if (inLiveProject && (t.taskStatus?.name || '').toLowerCase() === 'under review') {
      tasksInReview += 1;
    }
  }

  // ---- Project alerts ----
  const delayedOverdueProjects = projectAlertCandidates.filter(
    (c) => !c.completed && c.overdue && c.project.status === ProjectStatusEnum.DELAYED,
  );
  const overdueProjectCandidates = projectAlertCandidates.filter((c) => !c.completed && c.overdue);

  const criticalAlerts: any[] = [];
  const highAlerts: any[] = [];
  const mediumAlerts: any[] = [];

  if (delayedOverdueProjects.length > 0) {
    criticalAlerts.push({
      id: 'projects-delayed',
      severity: 'CRITICAL',
      kind: 'PROJECT_DELAYED',
      title: `${delayedOverdueProjects.length} Projects Delayed`,
      message: delayedOverdueProjects.map((c) => c.project.name).slice(0, 3).join(', '),
      projectIds: delayedOverdueProjects.map((c) => c.project.id),
      projectNames: delayedOverdueProjects.map((c) => c.project.name),
      href: '/projects',
    });
  }

  for (const c of overdueProjectCandidates) {
    if (c.completed || c.project.status === ProjectStatusEnum.DELAYED) {
      continue;
    }
    const isHighPriority =
      c.project.priority === ProjectPriority.HIGH ||
      c.project.priority === ProjectPriority.URGENT;
    if (isHighPriority) {
      highAlerts.push({
        id: `project-overdue-${c.project.id}`,
        severity: 'HIGH',
        kind: 'PROJECT_OVERDUE',
        title: `${c.project.name} is overdue`,
        message: `Project deadline was ${c.project.deadline}.`,
        projectId: c.project.id,
        projectName: c.project.name,
        href: '/projects',
      });
    }
  }

  if (highPriorityOverdue > 0) {
    criticalAlerts.push({
      id: 'high-priority-tasks-overdue',
      severity: 'CRITICAL',
      kind: 'TASKS_OVERDUE',
      title: `${highPriorityOverdue} High Priority Tasks Overdue`,
      message: overdueTaskAlerts.map((o) => o.taskTitle).slice(0, 3).join(', '),
      projectIds: overdueTaskAlerts.map((o) => o.projectId),
      taskIds: overdueTaskAlerts.map((o) => o.taskId),
      href: overdueTaskAlerts[0] ? `/tasks/${overdueTaskAlerts[0].taskId}` : '/tasks',
    });
  } else if (highPriorityDeadlineSoon > 0) {
    criticalAlerts.push({
      id: 'high-priority-tasks-due-soon',
      severity: 'HIGH',
      kind: 'TASKS_DUE_SOON',
      title: `${highPriorityDeadlineSoon} High Priority Tasks Due Soon`,
      message: soonTaskAlerts.map((s) => s.taskTitle).slice(0, 3).join(', '),
      projectIds: soonTaskAlerts.map((s) => s.projectId),
      taskIds: soonTaskAlerts.map((s) => s.taskId),
      href: soonTaskAlerts[0] ? `/tasks/${soonTaskAlerts[0].taskId}` : '/tasks',
    });
  }

  const upcomingProjectDeadlines = projectsByProgress.filter((p) => {
    if (isCompletedProject(p) || !p.deadline) return false;
    const days = daysUntil(p.deadline, today);
    return days >= 0 && days <= 7;
  });

  if (
    upcomingProjectDeadlines.length > 0 &&
    criticalAlerts.length === 0 &&
    highAlerts.length === 0
  ) {
    mediumAlerts.push({
      id: 'upcoming-deliverables',
      severity: 'MEDIUM',
      kind: 'UPCOMING_DEADLINES',
      title: `${upcomingProjectDeadlines.length} Project Deliverables Due Soon`,
      message: upcomingProjectDeadlines.slice(0, 3).map((p) => p.name).join(', '),
      projectIds: upcomingProjectDeadlines.map((p) => p.id),
      projectNames: upcomingProjectDeadlines.map((p) => p.name),
      href: '/projects',
    });
  }

  const allAlerts = [...criticalAlerts, ...highAlerts, ...mediumAlerts];

  // ---- Pending approvals ----
  // The same obligations the sidebar and the Approvals page count (approval-obligations): only what this viewer may decide
  // now, judged by the decision rules, never by status alone. Task reviews (subtasks included) and design approvals are
  // counted apart; the combined number is what the viewer must decide. Cached per viewer like the sidebar's count.
  const approvals = await cachedReviewObligations(userRole, userId, organizationId);
  const ordered = orderObligations([...approvals.taskReviewItems, ...approvals.designApprovalItems], approvals.today);
  const shown = ordered.slice(0, 5);
  const projectIds = [...new Set(shown.map((item) => item.projectId).filter((id): id is string => !!id))];
  const projectNames = new Map(
    projectIds.length
      ? (await Project.findAll({ where: { organizationId, id: projectIds }, attributes: ['id', 'name'] })).map(
          (project) => [project.id, project.name] as const,
        )
      : [],
  );
  // Navigation is built by the client from these ids (lib/approval-indicators: approvalHref), so a subtask opens under its parent.
  const pendingApprovals = shown.map((item) => ({
    id: `${item.kind}:${item.id}`,
    kind: item.kind,
    taskId: item.taskId,
    parentTaskId: item.parentTaskId ?? null,
    deliverableId: item.kind === 'DESIGN' ? item.id : null,
    taskTitle: item.taskTitle ?? null,
    designName: item.kind === 'DESIGN' ? item.title ?? null : null,
    projectId: item.projectId ?? null,
    projectName: item.projectId ? projectNames.get(item.projectId) ?? null : null,
    deadline: item.deadline,
    timing: timingOf(item.deadline, approvals.today),
  }));

  // ---- Upcoming deadlines list (mixed projects + tasks) ----
  const upcomingDeadlines: Array<Record<string, unknown>> = [];

  for (const p of projectsByProgress) {
    if (isCompletedProject(p) || !p.deadline) continue;
    const days = daysUntil(p.deadline, today);
    if (days < 0 || days > 7) continue;
    upcomingDeadlines.push({
      id: `project-${p.id}`,
      kind: 'PROJECT',
      title: p.name,
      projectId: p.id,
      projectName: p.name,
      deadline: p.deadline,
      daysLeft: days,
      priority: p.priority,
      href: '/projects',
    });
  }

  for (const t of taskRows) {
    if (isCompletedTask(t) || !t.deadline) continue;
    if (!liveProjectIds.has(t.projectId)) continue;
    const days = daysUntil(t.deadline, today);
    if (days < 0 || days > 7) continue;
    upcomingDeadlines.push({
      id: `task-${t.id}`,
      kind: 'TASK',
      title: t.title,
      projectId: t.projectId,
      projectName: t.project?.name || null,
      deadline: t.deadline,
      daysLeft: days,
      priority: t.priority,
      href: t.parentTaskId ? `/tasks/${t.parentTaskId}` : `/tasks/${t.id}`,
    });
  }

  upcomingDeadlines.sort((a, b) => (a.daysLeft as number) - (b.daysLeft as number));

  // ---- Recent activity ----
  const activityWhere: any = { organizationId };
  if (projectScope !== null) {
    activityWhere['$task.projectId$'] = { [Op.in]: projectScope };
  }
  const closedTaskIds = projectTasks.filter((t) => !mayOpenSubtask(subtasks, t)).map((t) => t.id);
  if (closedTaskIds.length > 0) activityWhere.taskId = { [Op.notIn]: closedTaskIds };
  const hiddenHistory = await hiddenHistoryIds(organizationId, subtasks);
  if (hiddenHistory.length > 0) activityWhere.id = { [Op.notIn]: hiddenHistory };
  const activityRows = await TaskActivityLog.findAll({
    where: activityWhere,
    include: [
      {
        model: Task,
        as: 'task',
        attributes: ['id', 'title', 'parentTaskId', 'projectId'],
        include: [{ model: Project, as: 'project', attributes: ['id', 'name'] }],
      },
      { model: User, as: 'user', attributes: USER_ATTRS },
    ],
    order: [['createdAt', 'DESC']],
    limit: 8,
  });

  const recentActivity = activityRows.map((log) => {
    const j = log.toJSON() as any;
    const task = j.task || null;
    const project = task?.project || null;
    return {
      id: j.id,
      user: j.user ? { id: j.user.id, name: j.user.name, avatar: j.user.avatar } : null,
      action: j.action as string,
      details: j.details || null,
      taskId: task?.id || null,
      taskTitle: task?.title || null,
      projectId: project?.id || null,
      projectName: project?.name || null,
      href: task?.id ? `/tasks/${task.id}` : null,
      createdAt: j.createdAt,
    };
  });

  // ---- KPIs ----
  const totalActiveProjects = projectsByProgress.filter(
    (p) => p.status === ProjectStatusEnum.ACTIVE && !isCompletedProject(p),
  ).length;

  // ---- Health metrics ----
  const productivity = progressFromUnits(taskUnitRows);

  // Out of the projects still running, the share that is on schedule. "Delayed" follows the
  // Delayed Projects tile: marked Delayed, or past its deadline without being finished.
  const runningProjects = projectsByProgress.filter(
    (p) => !isCompletedProject(p) && p.status !== ProjectStatusEnum.ARCHIVED,
  );
  const healthProjects = runningProjects.filter(
    (p) =>
      p.status !== ProjectStatusEnum.DELAYED &&
      !(p.deadline && daysUntil(p.deadline, today) < 0),
  );
  const projectHealth =
    runningProjects.length > 0
      ? Math.round((healthProjects.length / runningProjects.length) * 100)
      : null;

  const onTimeDelivery =
    completedWithDeadlineTotal > 0
      ? Math.round((completedOnTimeTotal / completedWithDeadlineTotal) * 100)
      : null;

  return {
    generatedAt: new Date().toISOString(),
    currentUser: currentUser
      ? {
          id: currentUser.id,
          name: currentUser.name,
          firstName: currentUser.firstName,
          lastName: currentUser.lastName,
          email: currentUser.email,
          avatar: currentUser.avatar,
        }
      : null,
    summary: {
      activeProjects: totalActiveProjects,
      delayedProjects,
      // Everything this viewer must decide now: task reviews and design approvals, each counted once.
      awaitingMyReview: approvals.total,
      // Task reviews (subtasks included) and design approvals, counted apart.
      pendingApprovals: approvals.taskReviews.total,
      designsAwaitingMyReview: approvals.designApprovals.total,
      upcomingDeadlines: upcomingDeadlines.length,
    },
    operationalSummary: {
      tasksDueToday,
      tasksOverdue,
      approvalsPending: approvals.total,
      projectsDueToday,
      tasksInReview,
      deliverablesAwaitingApproval: approvals.designApprovals.total,
    },
    health: {
      productivity,
      projectHealth,
      onTimeDelivery,
    },
    alerts: {
      items: allAlerts,
      criticalCount: criticalAlerts.length,
      highCount: highAlerts.length,
      mediumCount: mediumAlerts.length,
      hasAlerts: allAlerts.length > 0,
      primary: allAlerts[0] || null,
    },
    projects: buildingProjectRows,
    upcomingDeadlines,
    pendingApprovals,
    recentActivity,
  };
}

/** Kept for backward compatibility with the existing `/dashboard/summary` route. */
export async function getSummary(
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<Record<string, unknown>> {
  const data = await getDashboard(userRole, userId, organizationId);
  const summary = data.summary as Record<string, number>;
  return {
    totalUsers: 0,
    totalProjects: summary.activeProjects + summary.delayedProjects,
    activeTasks: 0,
    pendingApprovals: summary.pendingApprovals,
    dashboard: data,
  };
}