/**
 * The review obligations this viewer can act on now: task reviews and design approvals, each decided by the same rules the
 * decision endpoints enforce (approval-eligibility). Counts, the sidebar number, the task indicators and the Approvals
 * sections all come from here, so they agree.
 *
 * The database narrows the candidates first (organization, Under Review, and for someone who approves some projects, only
 * those projects and the work they assigned). Every candidate is then judged by the decision rules, so the narrowing can
 * only remove what the rules would refuse anyway.
 */
import { Op } from 'sequelize';
import { Task } from '../models/task.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { OrganizationSetting } from '../models/organization.model';
import { Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import {
  decidableDesignIds,
  decidableTaskReviews,
  mayDecideApprovals,
  mayDecideTaskReview,
} from './approval-eligibility';
import { findTaskStatusByName } from './task-activity.service';
import { dateIn, usableTimezone } from './approval-list-rules';
import {
  Obligation,
  ObligationCounts,
  combinedTotal,
  countObligations,
  distinctObligations,
  timingOf,
  urgencyRank,
} from './approval-obligation-rules';
import { Project } from '../models/project.model';
import { getCachedObligations, invalidateOrganization } from './review-obligation-cache';

const taskAuthorization = new TaskAuthorizationService();

export interface ReviewObligations {
  /** The organization's today, as YYYY-MM-DD: what "overdue" and "due today" are measured against. */
  today: string;
  taskReviews: ObligationCounts;
  designApprovals: ObligationCounts;
  /** Distinct obligations of both kinds: the sidebar's number. */
  total: number;
  /** The obligations themselves: task reviews, and design approvals. */
  taskReviewItems: Obligation[];
  designApprovalItems: Obligation[];
  /** Obligations of both kinds per project. */
  byProject: Record<string, number>;
  /** Waiting subtasks per parent task, so that the parent can say so without its subtasks being opened. */
  subtasksWaitingByParent: Record<string, number>;
  /**
   * Design approvals waiting per task (the task the design belongs to), with the first such design, so a row can open it.
   * A design is never listed here for a task that is not under review: decidableDesignIds requires that.
   */
  designApprovalsByTask: Record<string, { count: number; deliverableId: string }>;
}

/**
 * Task reviews this viewer may approve or send back. Only tasks in Under Review are looked at, narrowed in the database to
 * the projects this person approves in plus the work they assigned. Each one is then judged with the context the approve
 * and reject endpoints use, so an Owner-assigned task, the assignee's own task, a closed project and a missing permission
 * are all excluded here exactly as they are refused there.
 */
export async function taskReviewObligations(
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<Obligation[]> {
  if (!(await mayDecideApprovals(userId, organizationId))) return [];
  const underReview = await findTaskStatusByName(organizationId, 'Under Review');
  if (!underReview) return [];

  const where: any = { organizationId, statusId: underReview.id };
  const authority = await taskAuthorization.approvalAuthority(userRole, userId, organizationId);
  if (authority) {
    // Only what the decision rules could ever allow: work in projects this person approves in, or work they assigned.
    where[Op.or] = [
      ...(authority.projectIds.length > 0 ? [{ projectId: { [Op.in]: authority.projectIds } }] : []),
      { assignedBy: userId },
    ];
  }

  const tasks = await Task.findAll({
    where,
    attributes: [
      'id',
      'title',
      'projectId',
      'parentTaskId',
      'taskType',
      'assigneeId',
      'assignedBy',
      'createdBy',
      'deadline',
    ],
  });
  const contexts = await taskAuthorization.resolveMany({ userRole, userId, organizationId }, tasks);

  return tasks
    .filter((task) => {
      const ctx = contexts.get(task.id);
      return !!ctx && taskAuthorization.canViewTask(ctx) && mayDecideTaskReview(ctx);
    })
    .map((task) => ({
      kind: 'TASK' as const,
      id: task.id,
      taskId: task.id,
      title: task.title,
      taskTitle: task.title,
      projectId: task.projectId,
      parentTaskId: task.parentTaskId,
      deadline: task.deadline,
    }));
}

/**
 * Designs this viewer may decide now: pending, the latest submitted version, on a task in an active review round, and
 * allowed by the same rule the decision endpoint applies (see decidableDesignIds).
 */
export async function designApprovalObligations(
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<Obligation[]> {
  const ids = await decidableDesignIds(userRole, userId, organizationId);
  if (ids.length === 0) return [];
  const designs = await TaskDeliverable.findAll({
    where: { organizationId, id: ids },
    attributes: ['id', 'name', 'taskId'],
    include: [
      {
        model: Task,
        as: 'task',
        attributes: ['title', 'projectId', 'parentTaskId', 'deadline'],
        required: true,
      },
    ],
  });
  return designs.map((design) => {
    const task = (design as unknown as {
      task: { title: string; projectId: string; parentTaskId: string | null; deadline: string | null };
    }).task;
    return {
      kind: 'DESIGN' as const,
      id: design.id,
      taskId: design.taskId,
      title: design.name,
      taskTitle: task.title,
      projectId: task.projectId,
      parentTaskId: task.parentTaskId,
      deadline: task.deadline,
    };
  });
}

/** Everything this viewer must decide now, counted against the organization's today. Not cached: see the cached form. */
export async function reviewObligations(
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<ReviewObligations> {
  const organization = await OrganizationSetting.findByPk(organizationId, { attributes: ['timezone'] });
  const today = dateIn(usableTimezone(organization?.timezone), new Date());
  const [taskReviewItems, designApprovalItems] = await Promise.all([
    taskReviewObligations(userRole, userId, organizationId),
    designApprovalObligations(userRole, userId, organizationId),
  ]);

  const everything = distinctObligations([...taskReviewItems, ...designApprovalItems]);
  const byProject: Record<string, number> = {};
  const subtasksWaitingByParent: Record<string, number> = {};
  const designApprovalsByTask: Record<string, { count: number; deliverableId: string }> = {};
  for (const item of everything) {
    if (item.projectId) byProject[item.projectId] = (byProject[item.projectId] ?? 0) + 1;
    if (item.kind === 'TASK' && item.parentTaskId) {
      subtasksWaitingByParent[item.parentTaskId] = (subtasksWaitingByParent[item.parentTaskId] ?? 0) + 1;
    }
    if (item.kind === 'DESIGN') {
      const entry = designApprovalsByTask[item.taskId];
      if (entry) entry.count += 1;
      else designApprovalsByTask[item.taskId] = { count: 1, deliverableId: item.id };
    }
  }

  return {
    today,
    taskReviews: countObligations(taskReviewItems, today),
    designApprovals: countObligations(designApprovalItems, today),
    total: combinedTotal(taskReviewItems, designApprovalItems),
    taskReviewItems,
    designApprovalItems,
    byProject,
    subtasksWaitingByParent,
    designApprovalsByTask,
  };
}

/**
 * The same answer, kept briefly per viewer in the shared store (review-obligation-cache). Writes clear the organization's
 * answers (see the review-cache middleware). Decisions never read this: they check permissions on each request.
 */
export function cachedReviewObligations(
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<ReviewObligations> {
  return getCachedObligations(organizationId, userId, userRole, () =>
    reviewObligations(userRole, userId, organizationId),
  );
}

/** Forget what this organization's viewers were shown. */
export function invalidateReviewObligations(organizationId: string): void {
  invalidateOrganization(organizationId);
}

export interface TaskReviewRow {
  taskId: string;
  title: string;
  projectId: string | null;
  projectName: string | null;
  parentTaskId: string | null;
  deadline: string | null;
  /** Overdue, due today, later or no deadline: the task's deadline, never an approval deadline. */
  timing: 'OVERDUE' | 'DUE_TODAY' | 'LATER' | 'NONE';
}

/**
 * One page of the task reviews this viewer may decide, most urgent first: overdue, then due today, then later, then
 * undated; older deadlines first within each group, then by task id so that pages never swap rows.
 */
export async function taskReviewPage(
  userRole: Role,
  userId: number,
  organizationId: string,
  page: number,
  limit: number,
): Promise<{ today: string; items: TaskReviewRow[]; pagination: { page: number; limit: number; total: number; totalPages: number } }> {
  const result = await cachedReviewObligations(userRole, userId, organizationId);
  const ordered = [...result.taskReviewItems].sort((a, b) => {
    const [groupA, dayA] = urgencyRank(a.deadline, result.today);
    const [groupB, dayB] = urgencyRank(b.deadline, result.today);
    return groupA - groupB || dayA.localeCompare(dayB) || a.id.localeCompare(b.id);
  });
  const candidates = ordered.slice((page - 1) * limit, page * limit);
  // The page is checked again now, against the current permissions and assignments, before anything is shown. The cache
  // can be a few seconds old; this check cannot, and it costs the same few queries whatever the page holds.
  const current = await Task.findAll({
    where: { organizationId, id: candidates.map((item) => item.taskId) },
    attributes: ['id', 'projectId', 'parentTaskId', 'taskType', 'assigneeId', 'assignedBy', 'createdBy', 'deadline'],
  });
  const stillDecidable = await decidableTaskReviews(userRole, userId, organizationId, current);
  const slice = candidates.filter((item) => stillDecidable.has(item.taskId));
  const projectIds = [...new Set(slice.map((item) => item.projectId).filter((id): id is string => !!id))];
  const projects = projectIds.length
    ? await Project.findAll({ where: { organizationId, id: projectIds }, attributes: ['id', 'name'] })
    : [];
  const names = new Map(projects.map((project) => [project.id, project.name]));
  return {
    today: result.today,
    items: slice.map((item) => ({
      taskId: item.taskId,
      title: item.title ?? '',
      projectId: item.projectId ?? null,
      projectName: item.projectId ? names.get(item.projectId) ?? null : null,
      parentTaskId: item.parentTaskId ?? null,
      deadline: item.deadline,
      timing: timingOf(item.deadline, result.today),
    })),
    pagination: {
      page,
      limit,
      total: ordered.length,
      totalPages: Math.ceil(ordered.length / limit),
    },
  };
}
