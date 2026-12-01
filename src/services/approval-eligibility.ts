/**
 * Which approvals a person can act on right now, for lists and counts. Nothing is decided here that the decision
 * endpoints do not decide: each task gets the context `canViewTask` and `canApproveStage` read, and a design is judged
 * by `canDecideDesignVersion`, the same rule its version list reports.
 */
import { Op } from 'sequelize';
import { Task } from '../models/task.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { AccessLevel, DeliverableApprovalState, Role } from '../types';
import { TaskAccessContext, TaskAuthorizationService } from './task-authorization.service';
import { canDecideDesignVersion } from './design-decision-rights';
import { findTaskStatusByName } from './task-activity.service';

const taskAuthorization = new TaskAuthorizationService();

const ACCESS_ATTRIBUTES = ['id', 'projectId', 'parentTaskId', 'assigneeId', 'assignedBy', 'createdBy', 'statusId'];

/**
 * The decision routes refuse anyone for whom "Edit Approvals" was explicitly set below create and update. A role that
 * was never given the permission is unaffected: the record rules decide.
 */
export async function mayDecideApprovals(userId: number, organizationId: string): Promise<boolean> {
  const { getPermissionOverrides } = await import('./effective-permissions.service');
  const level = (await getPermissionOverrides(userId, organizationId)).get('EDIT_APPROVALS');
  return level !== AccessLevel.NONE && level !== AccessLevel.VIEW;
}

/** Whether a task under review waits on this person: they hold the approval, and it is not their own work. */
export function mayDecideTaskReview(ctx: TaskAccessContext): boolean {
  if (!taskAuthorization.canApproveStage(ctx, 'manager')) return false;
  // Nobody signs off their own work. Whoever passes the final stage (Owner, Admin) is the exception.
  return !ctx.isAssignee || taskAuthorization.canApproveStage(ctx, 'owner');
}

/** Of these tasks under review, the ones this person may approve or send back. */
export async function decidableTaskReviews(
  userRole: Role,
  userId: number,
  organizationId: string,
  tasks: Task[],
): Promise<Set<string>> {
  if (tasks.length === 0 || !(await mayDecideApprovals(userId, organizationId))) return new Set();
  const contexts = await taskAuthorization.resolveMany({ userRole, userId, organizationId }, tasks);
  return new Set(
    [...contexts]
      .filter(([, ctx]) => taskAuthorization.canViewTask(ctx) && mayDecideTaskReview(ctx))
      .map(([taskId]) => taskId),
  );
}

/**
 * The designs this person can decide now, by design id. Only the organization's designs that are awaiting a decision on
 * a task under review are looked at: the work queue, not the approval history.
 */
export async function decidableDesignIds(
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<string[]> {
  if (!(await mayDecideApprovals(userId, organizationId))) return [];
  const underReview = await findTaskStatusByName(organizationId, 'Under Review');
  if (!underReview) return [];

  const waiting = await TaskDeliverable.findAll({
    where: { organizationId, requiresApproval: true, withdrawnAt: null, approvalStatus: DeliverableApprovalState.PENDING_APPROVAL },
    attributes: ['id', 'taskId', 'latestVersionNumber'],
    include: [
      { model: Task, as: 'task', required: true, where: { organizationId, statusId: underReview.id }, attributes: [] },
    ],
  });
  if (waiting.length === 0) return [];

  const [tasks, versions] = await Promise.all([
    Task.findAll({
      where: { organizationId, id: { [Op.in]: [...new Set(waiting.map((d) => d.taskId))] } },
      attributes: ACCESS_ATTRIBUTES,
    }),
    TaskDeliverableVersion.findAll({
      where: {
        organizationId,
        deliverableId: { [Op.in]: waiting.map((d) => d.id) },
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
      },
      attributes: ['deliverableId', 'versionNumber', 'uploadedBy'],
    }),
  ]);
  const contexts = await taskAuthorization.resolveMany({ userRole, userId, organizationId }, tasks);
  const versionOf = new Map(versions.map((v) => [`${v.deliverableId}:${v.versionNumber}`, v]));

  return waiting
    .filter((design) => {
      const ctx = contexts.get(design.taskId);
      // Only the latest submitted version is ever decided.
      const latest = versionOf.get(`${design.id}:${design.latestVersionNumber}`);
      if (!ctx || !latest || !taskAuthorization.canViewTask(ctx)) return false;
      return canDecideDesignVersion({
        requiresApproval: true,
        pending: true,
        latest: true,
        inReviewRound: true,
        canApproveStage: taskAuthorization.canApproveStage(ctx, 'manager'),
        isAssignee: ctx.isAssignee,
        isOwner: userRole === Role.OWNER,
        isUploader: latest.uploadedBy === userId,
      });
    })
    .map((design) => design.id);
}
