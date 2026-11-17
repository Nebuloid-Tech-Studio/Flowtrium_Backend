import { Includeable, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import { Department } from '../models/department.model';
import { User } from '../models/user.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskMember } from '../models/task-member.model';
import { TaskComment } from '../models/task-comment.model';
import { TaskAttachment } from '../models/task-attachment.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { OrganizationApprovalWorkflow } from '../models/organization-approval-workflow.model';
import { Role, TaskActivityAction, TaskType } from '../types';
import {
  TaskAuthorizationService,
  TaskAccessContext,
  TaskPermissions,
} from './task-authorization.service';
import {
  createActivityLog,
  getUnderReviewStatus,
  getCompletedStatus,
  getRevisionRequiredStatus,
} from './task-activity.service';
import { getRequiredDeliverableApprovalState } from './task-deliverable.service';
import { DeliverableApprovalGateError } from '../utils/task-service-error';
import { driveIdOf, getStorageProvider } from './storage.service';
import { notifyReviewRequested, notifyTaskDecision } from './task-notifications.service';

const taskAuthorization = new TaskAuthorizationService();

const USER_ATTRS = ['id', 'name', 'email', 'avatar'];

const PROJECT_ATTRS = [
  'id',
  'name',
  'projectCode',
  'description',
  'statusId',
  'priority',
  'visibility',
  'startDate',
  'endDate',
  'deadline',
  'departmentId',
  'ownerId',
  'managerId',
  'progress',
  'createdAt',
  'updatedAt',
];

const REVIEW_INCLUDE: Includeable[] = [
  {
    model: Project,
    as: 'project',
    attributes: PROJECT_ATTRS,
    include: [
      { model: User, as: 'manager', attributes: USER_ATTRS },
      { model: User, as: 'owner', attributes: USER_ATTRS },
    ],
  },
  { model: Department, as: 'department', attributes: ['id', 'name', 'code'] },
  { model: User, as: 'assignee', attributes: USER_ATTRS },
  { model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'color', 'isCompleted'] },
  { model: User, as: 'creator', attributes: USER_ATTRS },
  { model: User, as: 'updater', attributes: USER_ATTRS },
  {
    model: Task,
    as: 'subtasks',
    where: { taskType: TaskType.SUBTASK },
    required: false,
    attributes: ['id', 'title', 'parentTaskId', 'sortOrder'],
    include: [{ model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'isCompleted'] }],
    order: [['sortOrder', 'ASC'], ['createdAt', 'ASC']],
  },
  {
    model: TaskMember,
    as: 'taskMembers',
    include: [{ model: User, attributes: USER_ATTRS }],
  },
  {
    model: TaskComment,
    as: 'comments',
    include: [{ model: User, attributes: USER_ATTRS }],
    order: [['createdAt', 'ASC']],
  },
  {
    model: TaskAttachment,
    as: 'attachments',
    include: [{ model: User, as: 'uploader', attributes: USER_ATTRS }],
    order: [['createdAt', 'ASC']],
  },
  {
    model: TaskActivityLog,
    as: 'activityLogs',
    include: [{ model: User, attributes: USER_ATTRS }],
    order: [['createdAt', 'ASC']],
  },
];

export interface ReviewActor {
  id: number;
  name: string;
  email: string;
  avatar: string | null;
}

export interface ReviewLog {
  id: string;
  action: string;
  details: Record<string, unknown> | null;
  createdAt: Date;
  user?: ReviewActor | null;
}

export interface TimelineStep {
  title: string;
  completed: boolean;
  completedAt: Date | string | null;
  user: ReviewActor | null;
}

export interface ApprovalInfo {
  approvalRequired: boolean;
  canApprove: boolean;
  canReject: boolean;
  currentStage: 'manager' | 'owner' | null;
  waitingFor: string | null;
}

export interface TaskReviewPermissions extends TaskPermissions {
  canSubmitReview: boolean;
  canApprove: boolean;
  canReject: boolean;
}

type ApprovalStage = 'manager' | 'owner';

/**
 * Oldest first. The review timeline and approval state look for "the last approval after the
 * last rejection", so the order matters; an included association comes back in no fixed order.
 */
function toReviewLogs(logs: unknown[]): ReviewLog[] {
  return (logs || [])
    .map((log) => log as ReviewLog)
    .sort((a, b) => new Date(a.createdAt as any).getTime() - new Date(b.createdAt as any).getTime());
}

function detailsOf(log: ReviewLog): Record<string, any> {
  return (log.details || {}) as Record<string, any>;
}

function firstWhere(logs: ReviewLog[], predicate: (log: ReviewLog) => boolean): ReviewLog | null {
  return logs.find(predicate) || null;
}

function lastWhere(logs: ReviewLog[], predicate: (log: ReviewLog) => boolean): ReviewLog | null {
  for (let i = logs.length - 1; i >= 0; i -= 1) {
    if (predicate(logs[i])) {
      return logs[i];
    }
  }
  return null;
}

function statusNameOf(statusId: unknown, map: Map<string, string>): string | null {
  if (typeof statusId !== 'string') {
    return null;
  }
  return map.get(statusId) || null;
}

function isStartEvent(log: ReviewLog, statusNames: Map<string, string>): boolean {
  const d = detailsOf(log);
  if (log.action === TaskActivityAction.STATUS_CHANGED) {
    const toName =
      (d.toName as string | undefined) ||
      statusNameOf(d.toStatusId, statusNames) ||
      statusNameOf(d.new, statusNames);
    if (toName && toName.toLowerCase() === 'in progress') {
      return true;
    }
  }
  if (log.action === TaskActivityAction.UPDATED) {
    const changes: Array<{ field: string; old: unknown; new: unknown }> = Array.isArray(d.changes)
      ? d.changes
      : [];
    const progressChange = changes.find((c) => c.field === 'progress');
    if (progressChange && Number(progressChange.old) === 0 && Number(progressChange.new) > 0) {
      return true;
    }
  }
  return false;
}

export function buildReviewTimeline(
  task: Record<string, any>,
  logs: ReviewLog[],
  statusNames: Map<string, string>,
): TimelineStep[] {
  const createdLog = firstWhere(logs, (l) => l.action === TaskActivityAction.CREATED);
  const assignedLog = firstWhere(logs, (l) => l.action === TaskActivityAction.ASSIGNED);
  const startedLog = firstWhere(logs, (l) => isStartEvent(l, statusNames));
  const isSubmission = (l: ReviewLog) => detailsOf(l).transition === 'SUBMITTED_FOR_REVIEW';
  const firstSubmittedLog = firstWhere(logs, isSubmission);
  // The latest submission, so a resubmitted task shows when it was sent in again.
  const submittedLog = lastWhere(logs, isSubmission);
  const rejectedLog = lastWhere(logs, (l) => detailsOf(l).transition === 'REJECTED');
  // A rejection, or the Owner reopening a finished task, supersedes any approval recorded before it.
  const sinceLastRejection = rejectedLog ? logs.slice(logs.lastIndexOf(rejectedLog) + 1) : logs;
  const finalApprovalLog = lastWhere(
    sinceLastRejection,
    (l) => detailsOf(l).transition === 'APPROVED' && detailsOf(l).completed === true,
  );
  const completedLog = lastWhere(sinceLastRejection, (l) => l.action === TaskActivityAction.COMPLETED);

  const isCompleted =
    task.taskStatus?.isCompleted === true || !!finalApprovalLog || !!completedLog;
  const isUnderReview = isUnderReviewStatus(task);
  const phase = reviewPhaseOf(logs);

  let state: 'pending' | 'in_progress' | 'in_review' | 'revision' | 'completed';
  if (isCompleted) {
    state = 'completed';
  } else if (phase === 'revision') {
    state = 'revision';
  } else if (phase === 'in_review' || isUnderReview) {
    state = 'in_review';
  } else if (!!startedLog || Number(task.progress) > 0) {
    state = 'in_progress';
  } else {
    state = 'pending';
  }

  const hasAssignee = !!task.assigneeId || !!assignedLog;
  const step = (
    title: string,
    completed: boolean,
    completedAt: Date | string | null,
    user: ReviewActor | null,
  ): TimelineStep => ({ title, completed, completedAt, user });

  const created = step(
    'Task Created',
    true,
    createdLog?.createdAt || task.createdAt || null,
    createdLog?.user || task.creator || null,
  );
  const assigned = step(
    'Assigned',
    hasAssignee,
    assignedLog?.createdAt || null,
    assignedLog?.user || null,
  );
  const started = step(
    'Task Started',
    state !== 'pending',
    // Work that was submitted without being marked "In Progress" first started no later than that.
    startedLog?.createdAt || firstSubmittedLog?.createdAt || null,
    startedLog?.user || firstSubmittedLog?.user || null,
  );
  const submitted = step(
    'Submitted For Review',
    state === 'in_review' || state === 'revision' || state === 'completed',
    submittedLog?.createdAt || null,
    submittedLog?.user || null,
  );
  const revision = step(
    'Revision Required',
    state === 'revision',
    rejectedLog?.createdAt || null,
    rejectedLog?.user || null,
  );
  const review = step(
    'Review',
    state === 'completed',
    finalApprovalLog?.createdAt || null,
    finalApprovalLog?.user || null,
  );
  const completed = step(
    'Completed',
    state === 'completed',
    isCompleted
      ? finalApprovalLog?.createdAt || completedLog?.createdAt || task.updatedAt || null
      : null,
    completedLog?.user || finalApprovalLog?.user || null,
  );

  switch (state) {
    case 'completed':
      return [created, assigned, started, submitted, review, completed];
    case 'revision':
      return [created, assigned, started, submitted, revision];
    case 'in_review':
      return [created, assigned, started, submitted];
    case 'in_progress':
      return [created, assigned, started];
    default:
      return [created, assigned];
  }
}

export function buildApprovalStages(_workflow: OrganizationApprovalWorkflow | null): ApprovalStage[] {
  // One sign-off completes a task: the project manager's approval is final. The Owner can
  // approve as well, and is the only one who can reopen a task after it was approved.
  return ['manager'];
}

function reviewPhaseOf(logs: ReviewLog[]): 'none' | 'in_review' | 'revision' | 'completed' {
  let phase: 'none' | 'in_review' | 'revision' | 'completed' = 'none';
  for (const log of logs) {
    const d = detailsOf(log);
    if (d.transition === 'SUBMITTED_FOR_REVIEW') {
      phase = 'in_review';
    } else if (d.transition === 'REJECTED') {
      phase = 'revision';
    } else if (d.transition === 'APPROVED' && d.completed === true) {
      phase = 'completed';
    } else if (log.action === TaskActivityAction.COMPLETED) {
      phase = 'completed';
    }
  }
  return phase;
}

function computePendingStage(logs: ReviewLog[], stages: ApprovalStage[]): ApprovalStage | null {
  if (stages.length === 0) {
    return null;
  }
  const approved = new Set<ApprovalStage>();
  for (const log of logs) {
    const d = detailsOf(log);
    if (d.transition === 'SUBMITTED_FOR_REVIEW' || d.transition === 'REJECTED') {
      approved.clear();
    }
    // Only an approval that completed the task counts. A first-step approval from the old
    // two-step flow completed nothing, so such a task is still waiting for its one sign-off.
    if (d.transition === 'APPROVED' && typeof d.stage === 'string' && d.completed === true) {
      approved.add(d.stage as ApprovalStage);
    }
  }
  for (const stage of stages) {
    if (!approved.has(stage)) {
      return stage;
    }
  }
  return null;
}

function stageLabel(stage: ApprovalStage | null): string | null {
  if (stage === 'owner') {
    return 'Owner';
  }
  if (stage === 'manager') {
    return 'Project Manager';
  }
  return null;
}

function isTaskCompleted(task: Record<string, any>): boolean {
  return task.taskStatus?.isCompleted === true;
}

/** The organization Owner: their decision is final and overrides a Manager's. */
function isOrganizationOwner(ctx: TaskAccessContext): boolean {
  return taskAuthorization.canApproveStage(ctx, 'owner');
}

/** Nobody signs off their own work. The Owner, as the final authority, is the one exception. */
function isOwnWork(ctx: TaskAccessContext): boolean {
  return ctx.isAssignee && !isOrganizationOwner(ctx);
}

function isUnderReviewStatus(task: Record<string, any>): boolean {
  return (task.taskStatus?.name || '').toLowerCase() === 'under review';
}

export function computeApproval(
  workflow: OrganizationApprovalWorkflow | null,
  task: Record<string, any>,
  logs: ReviewLog[],
  ctx: TaskAccessContext,
): ApprovalInfo {
  const stages = buildApprovalStages(workflow);
  const phase = reviewPhaseOf(logs);
  const completed = isTaskCompleted(task);
  const pendingStage = computePendingStage(logs, stages);
  const inReview = !completed && (phase === 'in_review' || isUnderReviewStatus(task));

  let canApprove = false;
  let canReject = false;
  if (pendingStage && inReview) {
    canApprove = taskAuthorization.canApproveStage(ctx, pendingStage) && !isOwnWork(ctx);
    canReject = canApprove;
  }
  // The Owner outranks every other approver and may send a finished task back for changes.
  if (completed && isOrganizationOwner(ctx)) {
    canReject = true;
  }

  return {
    approvalRequired: !!workflow?.approvalRequiredBeforeCompletion,
    canApprove,
    canReject,
    currentStage: completed ? null : pendingStage,
    // A manager can't approve their own task, so when they are the assignee the Owner decides.
    waitingFor: stageLabel(
      completed
        ? null
        : pendingStage === 'manager' && !!task.assigneeId && task.assigneeId === ctx.project?.managerId
          ? 'owner'
          : pendingStage,
    ),
  };
}

export function buildReviewPagePermissions(
  ctx: TaskAccessContext,
  approval: ApprovalInfo,
): TaskReviewPermissions {
  return {
    ...taskAuthorization.getPermissions(ctx),
    canSubmitReview: taskAuthorization.canSubmitReview(ctx),
    canApprove: approval.canApprove,
    canReject: approval.canReject,
  };
}

export async function getTaskReviewPage(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const fullTask = await Task.findOne({
    where: { id: taskId, organizationId },
    include: REVIEW_INCLUDE,
  });

  if (!fullTask) {
    throw new Error('Task not found');
  }

  const [workflow, statuses] = await Promise.all([
    OrganizationApprovalWorkflow.findOne({ where: { organizationId } }),
    TaskStatus.findAll({ where: { organizationId } }),
  ]);

  const statusNames = new Map(statuses.map((s) => [s.id, s.name]));
  const t = fullTask.toJSON() as any;
  const logs = toReviewLogs(t.activityLogs || []);

  const subtasks: Array<Record<string, unknown>> = (t.subtasks || []).map((s: any) => ({
    id: s.id,
    taskId: s.parentTaskId,
    title: s.title,
    completed: s.taskStatus?.isCompleted === true,
    sortOrder: s.sortOrder,
  }));

  const members: Array<Record<string, unknown>> = (t.taskMembers || []).map((m: any) => ({
    id: m.id,
    userId: m.userId,
    joinedAt: m.joinedAt,
    user: m.user || null,
  }));

  const provider = getStorageProvider();
  // Files kept in Google Drive are fetched through the signed-in download route; only local
  // files have a public address (a Drive file id is not a path on this server).
  const attachments: Array<Record<string, unknown>> = (t.attachments || []).map((a: any) => ({
    ...a,
    url:
      a.url ||
      (driveIdOf(a)
        ? `/api/tasks/${t.id}/attachments/${a.id}/download`
        : provider.getPublicUrl
          ? provider.getPublicUrl(a.storageKey)
          : null),
  }));

  const comments: Array<Record<string, unknown>> = (t.comments || []).map((c: any) => ({
    id: c.id,
    comment: c.comment,
    editedAt: c.editedAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    user: c.user || null,
  }));

  const approval = computeApproval(workflow, t, logs, ctx);
  const reviewTimeline = buildReviewTimeline(t, logs, statusNames);
  const activityTimeline: Array<Record<string, unknown>> = logs
    .slice()
    .reverse()
    .map((log) => ({
      id: log.id,
      actor: log.user || null,
      action: log.action,
      details: log.details,
      createdAt: log.createdAt,
    }));

  const summary = {
    subtaskCount: subtasks.length,
    completedSubtasks: subtasks.filter((s) => s.completed === true).length,
    commentsCount: comments.length,
    attachmentsCount: attachments.length,
    activityCount: logs.length,
    memberCount: members.length,
  };

  const project = t.project
    ? {
        id: t.project.id,
        name: t.project.name,
        projectCode: t.project.projectCode,
        description: t.project.description,
        statusId: t.project.statusId,
        priority: t.project.priority,
        visibility: t.project.visibility,
        startDate: t.project.startDate,
        endDate: t.project.endDate,
        deadline: t.project.deadline,
        departmentId: t.project.departmentId,
        ownerId: t.project.ownerId,
        managerId: t.project.managerId,
        progress: t.project.progress,
        createdAt: t.project.createdAt,
        updatedAt: t.project.updatedAt,
        owner: t.project.owner || null,
        manager: t.project.manager || null,
      }
    : null;

  const taskCore = {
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
    taskType: t.taskType,
    parentTaskId: t.parentTaskId,
    departmentId: t.departmentId,
    assigneeId: t.assigneeId,
    createdBy: t.createdBy,
    updatedBy: t.updatedBy,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };

  return {
    task: taskCore,
    project,
    department: t.department || null,
    assignee: t.assignee || null,
    members,
    status: t.taskStatus || null,
    summary,
    permissions: buildReviewPagePermissions(ctx, approval),
    subtasks,
    attachments,
    comments,
    activityTimeline,
    reviewTimeline,
    approval,
    // Backwards-compatible flat fields (existing task detail consumers).
    ...taskCore,
    assigneeId: t.assigneeId,
    departmentId: t.departmentId,
    taskStatus: t.taskStatus || null,
    creator: t.creator || null,
    updater: t.updater || null,
    taskMembers: t.taskMembers || [],
  };
}

export async function getTaskActivity(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<Array<Record<string, unknown>>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const logs = await TaskActivityLog.findAll({
    where: { organizationId, taskId },
    include: [{ model: User, attributes: USER_ATTRS }],
    order: [['createdAt', 'DESC']],
  });

  return logs.map((log) => {
    const j = log.toJSON() as any;
    return {
      id: j.id,
      actor: j.user || null,
      action: j.action,
      details: j.details,
      createdAt: j.createdAt,
    };
  });
}

async function assertCanSubmitForReview(task: Task, organizationId: string): Promise<void> {
  const t = task.toJSON() as any;
  if (t.taskStatus?.isCompleted) {
    throw new Error('Cannot submit a completed task for review');
  }
  const underReview = await getUnderReviewStatus(organizationId);
  if (task.statusId === underReview.id) {
    throw new Error('Task is already under review');
  }
}

export async function submitForReview(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canSubmitReview(ctx)) {
    throw new Error('Forbidden');
  }

  const task = ctx.task!;
  const t = task.toJSON() as any;
  const oldStatusId = task.statusId;
  const oldStatusName = t.taskStatus?.name || null;

  await assertCanSubmitForReview(task, organizationId);
  const target = await getUnderReviewStatus(organizationId);

  await sequelize.transaction(async (tx: Transaction) => {
    await task.update({ statusId: target.id, updatedBy: userId }, { transaction: tx });
    await createActivityLog(
      organizationId,
      task.id,
      userId,
      TaskActivityAction.STATUS_CHANGED,
      {
        transition: 'SUBMITTED_FOR_REVIEW',
        stage: null,
        fromStatusId: oldStatusId,
        toStatusId: target.id,
        fromName: oldStatusName,
        toName: target.name,
      },
      tx,
    );
  });

  void notifyReviewRequested(organizationId, taskId, userId);
  return getTaskReviewPage(userRole, userId, organizationId, taskId);
}

async function loadWorkflow(organizationId: string): Promise<OrganizationApprovalWorkflow | null> {
  return OrganizationApprovalWorkflow.findOne({ where: { organizationId } });
}

async function loadReviewLogs(organizationId: string, taskId: string): Promise<ReviewLog[]> {
  const rows = await TaskActivityLog.findAll({
    where: { organizationId, taskId },
    include: [{ model: User, attributes: USER_ATTRS }],
    order: [['createdAt', 'ASC']],
  });
  return rows.map((row) => row.toJSON() as unknown as ReviewLog);
}

async function assertTaskAwaitingApproval(
  task: Task,
  logs: ReviewLog[],
  workflow: OrganizationApprovalWorkflow | null,
): Promise<{ pendingStage: ApprovalStage; stages: ApprovalStage[] }> {
  const t = task.toJSON() as any;
  if (t.taskStatus?.isCompleted) {
    throw new Error('Task is already completed');
  }
  const phase = reviewPhaseOf(logs);
  if (!(phase === 'in_review' || isUnderReviewStatus(t))) {
    throw new Error('Task is not submitted for review');
  }
  const stages = buildApprovalStages(workflow);
  const pendingStage = computePendingStage(logs, stages);
  if (!pendingStage) {
    throw new Error('Task is already fully approved');
  }
  return { pendingStage, stages };
}

export async function approveTask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  const task = ctx.task!;

  const workflow = await loadWorkflow(organizationId);
  const logs = await loadReviewLogs(organizationId, taskId);
  const awaiting = await assertTaskAwaitingApproval(task, logs, workflow);
  const { stages } = awaiting;

  if (!taskAuthorization.canApproveStage(ctx, awaiting.pendingStage) || isOwnWork(ctx)) {
    throw new Error('Forbidden');
  }

  const t = task.toJSON() as any;
  const lastStage = stages[stages.length - 1];
  // The Owner's approval is final: it completes the task whichever stage it was waiting at.
  const pendingStage = isOrganizationOwner(ctx) ? lastStage : awaiting.pendingStage;
  const finalApproval = pendingStage === lastStage;
  const oldStatusId = task.statusId;
  const oldStatusName = t.taskStatus?.name || null;

  // Deliverable gate: a task can only receive FINAL approval once every
  // required deliverable has an APPROVED latest version. Checked eagerly here
  // (no transaction needed) and re-checked with row locks inside the approval
  // transaction to close the stale-state race.
  if (finalApproval) {
    const gate = await getRequiredDeliverableApprovalState(organizationId, taskId);
    if (!gate.canApprove) {
      throw new DeliverableApprovalGateError(gate.blockingDeliverables);
    }
  }

  await sequelize.transaction(async (tx: Transaction) => {
    if (finalApproval) {
      const gate = await getRequiredDeliverableApprovalState(organizationId, taskId, {
        transaction: tx,
        lock: true,
      });
      if (!gate.canApprove) {
        throw new DeliverableApprovalGateError(gate.blockingDeliverables);
      }
      const completed = await getCompletedStatus(organizationId);
      await task.update(
        { statusId: completed.id, progress: 100, updatedBy: userId },
        { transaction: tx },
      );
      await createActivityLog(
        organizationId,
        task.id,
        userId,
        TaskActivityAction.STATUS_CHANGED,
        {
          transition: 'APPROVED',
          stage: pendingStage,
          completed: true,
          fromStatusId: oldStatusId,
          toStatusId: completed.id,
          fromName: oldStatusName,
          toName: completed.name,
        },
        tx,
      );
      await createActivityLog(
        organizationId,
        task.id,
        userId,
        TaskActivityAction.COMPLETED,
        { stage: pendingStage },
        tx,
      );
    } else {
      await createActivityLog(
        organizationId,
        task.id,
        userId,
        TaskActivityAction.STATUS_CHANGED,
        {
          transition: 'APPROVED',
          stage: pendingStage,
          completed: false,
          nextStage: stages[stages.length - 1],
        },
        tx,
      );
    }
  });

  if (finalApproval) void notifyTaskDecision(organizationId, taskId, userId, 'APPROVED');
  return getTaskReviewPage(userRole, userId, organizationId, taskId);
}

export async function rejectTask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  reason: string,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  const task = ctx.task!;

  const workflow = await loadWorkflow(organizationId);
  const logs = await loadReviewLogs(organizationId, taskId);
  const currentStatus = await TaskStatus.findByPk(task.statusId, { attributes: ['name', 'isCompleted'] });

  // Reopening: only the Owner can send an already approved, completed task back for changes.
  const reopened = currentStatus?.isCompleted === true;
  let pendingStage: ApprovalStage;
  if (reopened) {
    if (!isOrganizationOwner(ctx)) {
      throw new Error('Forbidden');
    }
    pendingStage = 'owner';
  } else {
    ({ pendingStage } = await assertTaskAwaitingApproval(task, logs, workflow));
    if (!taskAuthorization.canApproveStage(ctx, pendingStage) || isOwnWork(ctx)) {
      throw new Error('Forbidden');
    }
  }

  const oldStatusId = task.statusId;
  const oldStatusName = currentStatus?.name || null;

  await sequelize.transaction(async (tx: Transaction) => {
    const revision = await getRevisionRequiredStatus(organizationId);
    await task.update({ statusId: revision.id, updatedBy: userId }, { transaction: tx });
    await createActivityLog(
      organizationId,
      task.id,
      userId,
      TaskActivityAction.STATUS_CHANGED,
      {
        transition: 'REJECTED',
        stage: pendingStage,
        reason,
        reopened,
        fromStatusId: oldStatusId,
        toStatusId: revision.id,
        fromName: oldStatusName,
        toName: revision.name,
      },
      tx,
    );
    // The reviewer's note is also kept as a comment, so the assignee reads it on the task itself.
    await TaskComment.create(
      { organizationId, taskId: task.id, userId, comment: reason },
      { transaction: tx },
    );
  });

  void notifyTaskDecision(organizationId, taskId, userId, reopened ? 'REOPENED' : 'REJECTED', reason);
  return getTaskReviewPage(userRole, userId, organizationId, taskId);
}
