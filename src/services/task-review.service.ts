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
  getAssignedStatus,
  getCompletedStatus,
} from './task-activity.service';
import { getRequiredDeliverableApprovalState, parentRevisionScope, requiredDesignGateFor, unsubmittedScope } from './task-deliverable.service';
import { publishDrafts } from './design-submission.service';
import { assertStillAssignee } from './assignment-guard';
import { assertRevisionsAnswered } from './revision-ledger';
import { syncPendingDesigns } from './design-drive-sync.service';
import { isRevisionState } from './task-revision-state';
import { lockOpenProject } from './project-lock';
import { DeliverableApprovalGateError } from '../utils/task-service-error';
import { driveIdOf, getStorageProvider } from './storage.service';
import { notifyReviewRequested, notifyTaskDecision } from './task-notifications.service';
import { canIntegrateSubtask } from './task-integration.service';
import {
  SUBTASK_ACCESS_ATTRIBUTES,
  SubtaskFacts,
  mayOpenSubtask,
  mayReadHistoryEntry,
  subtaskScope,
} from './task-visibility';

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
    attributes: [
      'id', 'title', 'parentTaskId', 'sortOrder', 'projectId', 'assigneeId', 'assignedBy', 'createdBy',
    ],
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
  state: 'done' | 'current' | 'sent_back';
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
  /** Subtasks only: may copy an approved design into the parent task. */
  canIntegrate?: boolean;
}

type ApprovalStage = 'manager' | 'owner';

/** Refusal for a task-level send-back while required designs are not approved (the same gate as approval). */
const DESIGNS_BLOCK_TASK_REVIEW = 'Designs must be approved before the task can be approved or sent back for changes.';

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

/**
 * The cycles that have happened, oldest first: created, assigned, then one block per review round.
 * Submitting opens a Review; a rejection marks it sent back and returns the task to Assigned;
 * an approval completes the task (Approved and Completed together).
 */
export function buildReviewTimeline(task: Record<string, any>, logs: ReviewLog[]): TimelineStep[] {
  const steps: TimelineStep[] = [];
  const add = (
    title: string,
    state: TimelineStep['state'],
    at: Date | string | null,
    user: ReviewActor | null,
  ) => {
    steps.push({ title, state, completedAt: at, user });
  };
  const lastNamed = (title: string): TimelineStep | null =>
    [...steps].reverse().find((s) => s.title === title) ?? null;
  const settle = () => steps.forEach((s) => {
    if (s.state === 'current') s.state = 'done';
  });

  const createdLog = firstWhere(logs, (l) => l.action === TaskActivityAction.CREATED);
  add(
    'Task Created',
    'done',
    createdLog?.createdAt || task.createdAt || null,
    createdLog?.user || task.creator || null,
  );

  const assignedLog = firstWhere(logs, (l) => l.action === TaskActivityAction.ASSIGNED);
  if (task.assigneeId || assignedLog) {
    add('Task Assigned', 'done', assignedLog?.createdAt || null, assignedLog?.user || null);
  }

  for (const log of logs) {
    const d = detailsOf(log);
    if (d.transition === 'SUBMITTED_FOR_REVIEW') {
      settle();
      add('Review', 'current', log.createdAt, log.user ?? null);
    } else if (d.transition === 'REJECTED' || d.type === 'SUBTASK_RETURNED') {
      const review = lastNamed('Review');
      if (review && review.state === 'current') review.state = 'sent_back';
      if (d.reopened === true) {
        const completed = lastNamed('Completed');
        if (completed) completed.state = 'sent_back';
      }
      settle();
      add('Task Assigned', 'current', log.createdAt, log.user ?? null);
    } else if (d.transition === 'APPROVED' && d.completed === true) {
      settle();
      add('Approved', 'done', log.createdAt, log.user ?? null);
      add('Completed', 'done', log.createdAt, log.user ?? null);
    }
  }

  if (task.taskStatus?.isCompleted === true && !lastNamed('Completed')) {
    add('Completed', 'done', task.updatedAt || null, null);
  }
  return steps;
}

export function buildApprovalStages(_workflow: OrganizationApprovalWorkflow | null): ApprovalStage[] {
  // One sign-off completes a task: the project manager's approval is final. The Owner can
  // approve as well, and is the only one who can reopen a task after it was approved.
  return ['manager'];
}

export function reviewPhaseOf(logs: ReviewLog[]): 'none' | 'in_review' | 'revision' | 'completed' {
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
  /** Every required design is approved. Task-level Approve and Request Revision wait for it at every stage. */
  designsSatisfied: boolean,
): ApprovalInfo {
  const stages = buildApprovalStages(workflow);
  const completed = isTaskCompleted(task);
  const pendingStage = computePendingStage(logs, stages);
  // The persisted status decides whether the task is under review. The review log says how a review began, not whether
  // it is still open: a task moved back to work by any other route must not keep its Review button.
  const inReview = !completed && isUnderReviewStatus(task);

  let canApprove = false;
  let canReject = false;
  if (pendingStage && inReview) {
    canApprove = taskAuthorization.canApproveStage(ctx, pendingStage) && !isOwnWork(ctx) && designsSatisfied;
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
  status: { name: string; isCompleted: boolean } | null,
): TaskReviewPermissions {
  return {
    ...taskAuthorization.getPermissions(ctx, status),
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

  const workflow = await OrganizationApprovalWorkflow.findOne({ where: { organizationId } });

  const t = fullTask.toJSON() as any;
  const logs = toReviewLogs(t.activityLogs || []);

  // Only the subtasks this person may open are listed, counted or named in the history. The task's own progress is
  // worked out as before.
  const everySubtask: SubtaskFacts[] = t.subtasks || [];
  const scope =
    everySubtask.length > 0 || logs.some((log) => !!detailsOf(log).subtaskId)
      ? await subtaskScope(userRole, userId, organizationId)
      : null;
  const subtasksById = new Map(everySubtask.map((s) => [s.id, s]));

  const subtasks: Array<Record<string, unknown>> = everySubtask.filter((s) => mayOpenSubtask(scope, s)).map((s: any) => ({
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

  const designGate = await requiredDesignGateFor(ctx, userRole, userId, organizationId, taskId);
  const approval = computeApproval(workflow, t, logs, ctx, designGate.satisfied);
  const reviewTimeline = buildReviewTimeline(t, logs);
  const activityTimeline: Array<Record<string, unknown>> = logs
    .filter((log) => mayReadHistoryEntry(scope, t.projectId, log.details, subtasksById))
    .reverse()
    .map((log) => ({
      id: log.id,
      actor: log.user || null,
      action: log.action,
      details: log.details,
      createdAt: log.createdAt,
    }));

  const lastTransition = logs
    .map((log) => detailsOf(log).transition)
    .filter((transition) => ['SUBMITTED_FOR_REVIEW', 'REJECTED', 'APPROVED'].includes(transition))
    .pop();

  const summary = {
    subtaskCount: subtasks.length,
    completedSubtasks: subtasks.filter((s) => s.completed === true).length,
    commentsCount: comments.length,
    attachmentsCount: attachments.length,
    activityCount: activityTimeline.length,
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
    needsRevision: isRevisionState(t.taskStatus?.name, lastTransition ?? null),
    designGate,
    summary,
    permissions: {
      ...buildReviewPagePermissions(ctx, approval, t.taskStatus ? { name: t.taskStatus.name, isCompleted: t.taskStatus.isCompleted === true } : null),
      // Only on subtasks: the parent's assignee, the project manager and the Owner may integrate.
      canIntegrate: t.parentTaskId
        ? await canIntegrateSubtask(userRole, userId, organizationId, taskId)
        : false,
    },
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

  const namesSubtasks = logs.some((log) => !!(log.details as { subtaskId?: unknown } | null)?.subtaskId);
  const scope = namesSubtasks ? await subtaskScope(userRole, userId, organizationId) : null;
  const subtasksById = new Map<string, SubtaskFacts>(
    scope
      ? (
          await Task.findAll({
            where: { organizationId, parentTaskId: taskId },
            attributes: SUBTASK_ACCESS_ATTRIBUTES,
          })
        ).map((s) => [s.id, s as unknown as SubtaskFacts])
      : [],
  );
  const readable = logs.filter((log) =>
    mayReadHistoryEntry(scope, ctx.task!.projectId, log.details, subtasksById),
  );

  return readable.map((log) => {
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

export const TASK_CHANGED_DURING_DECISION = 'The task changed while you were deciding. Reload and try again.';

/** Locks the task row. Submission, design uploads, design decisions and task decisions all take this lock first. */
async function lockTask(organizationId: string, taskId: string, tx: Transaction): Promise<Task> {
  const task = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
  if (!task) {
    throw new Error('Task not found');
  }
  return task;
}

export async function submitForReview(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  // Cheap refusal first. The parent task's assignee's own scope is decided under the task lock below, not here.
  if (!taskAuthorization.canSubmitReview(ctx) && !ctx.parentAssignee) {
    throw new Error('Forbidden');
  }

  const target = await getUnderReviewStatus(organizationId);
  const resubmitted = reviewPhaseOf(await loadReviewLogs(organizationId, taskId)) === 'revision';
  let designCount = 0;

  // One transaction publishes the drafts and moves the task into review. The row lock and the status check under it
  // mean a double click or a second submitter is refused, so reviewers are told once for each round.
  await sequelize.transaction(async (tx: Transaction) => {
    const task = await lockTask(organizationId, taskId, tx);
    assertStillAssignee(ctx, task, (c) => taskAuthorization.canSubmitReview(c) || c.parentAssignee === true);
    const current = await TaskStatus.findByPk(task.statusId, {
      attributes: ['name', 'isCompleted'],
      transaction: tx,
    });
    if (current?.isCompleted) {
      throw new Error('Cannot submit a completed task for review');
    }
    const underReview = task.statusId === target.id;
    const oldStatusId = task.statusId;
    let scope: string[] | undefined;
    if (underReview) {
      // Already in review, the assignee may submit only the required designs that were never submitted: the blocker the
      // review waits for. The review round continues; its status does not change.
      const own = ctx.isAssignee ? await unsubmittedScope(organizationId, taskId, userId, tx) : [];
      if (own.length === 0) {
        throw new Error('Task is already under review');
      }
      scope = own;
    } else if (!taskAuthorization.canSubmitReview(ctx)) {
      // The parent task's assignee publishes only their own corrected designs, decided against the designs as they are now.
      scope = await parentRevisionScope(ctx, organizationId, userId, taskId, tx);
      if (scope.length === 0) {
        throw new Error('Forbidden');
      }
    }
    const published = await publishDrafts(organizationId, task, userId, tx, scope);
    designCount = published.length;
    if (!underReview) {
      await assertRevisionsAnswered(organizationId, taskId, tx);
      await task.update({ statusId: target.id, updatedBy: userId }, { transaction: tx });
    }
    await createActivityLog(
      organizationId,
      task.id,
      userId,
      TaskActivityAction.STATUS_CHANGED,
      {
        transition: underReview ? 'DESIGN_SUBMITTED_IN_REVIEW' : 'SUBMITTED_FOR_REVIEW',
        stage: null,
        fromStatusId: oldStatusId,
        toStatusId: target.id,
        fromName: current?.name ?? null,
        toName: target.name,
        designVersionIds: published.map((p) => p.versionId),
      },
      tx,
    );
  });

  const { invalidateReviewObligations } = await import('./approval-obligations');
  invalidateReviewObligations(organizationId);
  void notifyReviewRequested(organizationId, taskId, userId, { designs: designCount, resubmitted });
  // The designs are submitted now, so Google Drive may have its copies. A failure is retried and changes nothing here.
  void syncPendingDesigns(organizationId);
  // A viewer of the task gets its review page; the parent assignee gets the outcome, since they may not open the subtask.
  if (!taskAuthorization.canViewTask(ctx)) {
    return { taskId, submitted: true, designs: designCount };
  }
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
  const current = await TaskStatus.findByPk(task.statusId, { attributes: ['name', 'isCompleted'] });
  const t = { taskStatus: current };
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
  /** Optional approval remark, kept as an ordinary comment on the task. */
  remark: string | null = null,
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

  // Deliverable gate: a task can be approved at any stage only once every required deliverable has an APPROVED latest
  // version. Checked eagerly here and re-checked with row locks inside the approval transaction.
  {
    const gate = await getRequiredDeliverableApprovalState(organizationId, taskId);
    if (!gate.canApprove) {
      throw new DeliverableApprovalGateError(gate.blockingDeliverables);
    }
  }

  await sequelize.transaction(async (tx: Transaction) => {
    await lockOpenProject(organizationId, task.projectId, tx, { decision: true });
    const locked = await lockTask(organizationId, taskId, tx);
    if (locked.statusId !== oldStatusId) {
      throw new Error(TASK_CHANGED_DURING_DECISION);
    }
    const gate = await getRequiredDeliverableApprovalState(organizationId, taskId, {
      transaction: tx,
      lock: true,
    });
    if (!gate.canApprove) {
      throw new DeliverableApprovalGateError(gate.blockingDeliverables);
    }
    if (finalApproval) {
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
    if (remark) {
      await TaskComment.create({ organizationId, taskId: task.id, userId, comment: remark }, { transaction: tx });
    }
  });

  const { invalidateReviewObligations } = await import('./approval-obligations');
  invalidateReviewObligations(organizationId);
  if (finalApproval) void notifyTaskDecision(organizationId, taskId, userId, 'APPROVED');
  else void notifyReviewRequested(organizationId, taskId, userId, { finalStage: true });
  return getTaskReviewPage(userRole, userId, organizationId, taskId);
}

/**
 * Sends a task back for changes inside the caller's transaction: its status becomes Assigned, the decision is logged, and
 * the reason is kept as a comment. Used by the Owner's send-back of a completed task, and by a design reopen that reopens
 * its completed task. The caller holds the project and task locks.
 */
export async function sendTaskBackInTransaction(
  tx: Transaction,
  args: {
    organizationId: string;
    task: Task;
    userId: number;
    reason: string;
    stage: ApprovalStage;
    reopened: boolean;
    fromStatusId: string;
    fromName: string | null;
  },
): Promise<void> {
  const { organizationId, task, userId, reason } = args;
  const assigned = await getAssignedStatus(organizationId);
  // Reopening a completed task starts a fresh work and approval cycle: its progress, left at 100 when it completed,
  // is reset. A send-back that was never completed keeps whatever progress it already had.
  await task.update(
    { statusId: assigned.id, updatedBy: userId, progress: 0 },
    { transaction: tx },
  );
  await createActivityLog(
    organizationId,
    task.id,
    userId,
    TaskActivityAction.STATUS_CHANGED,
    {
      transition: 'REJECTED',
      stage: args.stage,
      reason,
      reopened: args.reopened,
      fromStatusId: args.fromStatusId,
      toStatusId: assigned.id,
      fromName: args.fromName,
      toName: assigned.name,
    },
    tx,
  );
  // The reviewer's note is also kept as a comment, so the assignee reads it on the task itself.
  await TaskComment.create({ organizationId, taskId: task.id, userId, comment: reason }, { transaction: tx });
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
    const gate = await getRequiredDeliverableApprovalState(organizationId, taskId);
    if (!gate.canApprove) {
      throw new DeliverableApprovalGateError(gate.blockingDeliverables, DESIGNS_BLOCK_TASK_REVIEW);
    }
  }

  const oldStatusId = task.statusId;
  const oldStatusName = currentStatus?.name || null;

  await sequelize.transaction(async (tx: Transaction) => {
    await lockOpenProject(organizationId, task.projectId, tx, { decision: true });
    const locked = await lockTask(organizationId, taskId, tx);
    if (locked.statusId !== oldStatusId) {
      throw new Error(TASK_CHANGED_DURING_DECISION);
    }
    if (!reopened) {
      const gate = await getRequiredDeliverableApprovalState(organizationId, taskId, { transaction: tx, lock: true });
      if (!gate.canApprove) {
        throw new DeliverableApprovalGateError(gate.blockingDeliverables, DESIGNS_BLOCK_TASK_REVIEW);
      }
    }
    await sendTaskBackInTransaction(tx, {
      organizationId,
      task,
      userId,
      reason,
      stage: pendingStage,
      reopened,
      fromStatusId: oldStatusId,
      fromName: oldStatusName,
    });
  });

  const { invalidateReviewObligations } = await import('./approval-obligations');
  invalidateReviewObligations(organizationId);
  void notifyTaskDecision(organizationId, taskId, userId, reopened ? 'REOPENED' : 'REJECTED', reason);
  return getTaskReviewPage(userRole, userId, organizationId, taskId);
}
