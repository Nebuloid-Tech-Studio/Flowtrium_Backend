/**
 * The review obligations this viewer can act on now: task reviews and design approvals, each decided by the same rules the
 * decision endpoints enforce (approval-eligibility). Counts and the sidebar number come from here, so they agree.
 */
import { Task } from '../models/task.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { OrganizationSetting } from '../models/organization.model';
import { Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { decidableDesignIds, mayDecideApprovals, mayDecideTaskReview } from './approval-eligibility';
import { findTaskStatusByName } from './task-activity.service';
import { dateIn, usableTimezone } from './approval-list-rules';
import {
  Obligation,
  ObligationCounts,
  combinedTotal,
  countObligations,
} from './approval-obligation-rules';

const taskAuthorization = new TaskAuthorizationService();

export interface ReviewObligations {
  /** The organization's today, as YYYY-MM-DD: what "overdue" and "due today" are measured against. */
  today: string;
  taskReviews: ObligationCounts;
  designApprovals: ObligationCounts;
  /** Distinct obligations of both kinds: the sidebar's number. */
  total: number;
  /** The obligations themselves, for the screens that list or mark them. */
  taskReviewItems: Obligation[];
  designApprovalItems: Obligation[];
}

/**
 * Task reviews this viewer may approve or send back. Only tasks in Under Review are looked at; each one is then judged
 * with the context the approve and reject endpoints use, so an Owner-assigned task, the assignee's own task, a closed
 * project and a missing permission are all excluded here exactly as they are refused there.
 */
export async function taskReviewObligations(
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<Obligation[]> {
  if (!(await mayDecideApprovals(userId, organizationId))) return [];
  const underReview = await findTaskStatusByName(organizationId, 'Under Review');
  if (!underReview) return [];

  const tasks = await Task.findAll({
    where: { organizationId, statusId: underReview.id },
    attributes: ['id', 'projectId', 'parentTaskId', 'taskType', 'assigneeId', 'assignedBy', 'createdBy', 'deadline'],
  });
  const contexts = await taskAuthorization.resolveMany({ userRole, userId, organizationId }, tasks);

  return tasks
    .filter((task) => {
      const ctx = contexts.get(task.id);
      return !!ctx && taskAuthorization.canViewTask(ctx) && mayDecideTaskReview(ctx);
    })
    .map((task) => ({ kind: 'TASK' as const, id: task.id, taskId: task.id, deadline: task.deadline }));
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
    attributes: ['id', 'taskId'],
    include: [{ model: Task, as: 'task', attributes: ['deadline'], required: true }],
  });
  return designs.map((design) => ({
    kind: 'DESIGN' as const,
    id: design.id,
    taskId: design.taskId,
    deadline: (design as unknown as { task: { deadline: string | null } }).task.deadline,
  }));
}

/** Everything this viewer must decide now, counted against the organization's today. */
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
  return {
    today,
    taskReviews: countObligations(taskReviewItems, today),
    designApprovals: countObligations(designApprovalItems, today),
    total: combinedTotal(taskReviewItems, designApprovalItems),
    taskReviewItems,
    designApprovalItems,
  };
}
