/**
 * Revising existing work, for tasks and subtasks alike. A revision reopens the task or subtask the work belongs to; it never
 * creates another one. The person who gave the work keeps its assignee or gives it to someone else in the same step, and
 * the corrected design is the next version of the same design, approved again from the start.
 *
 * Which work is reopened: a design that came from a subtask is revised on that subtask, whatever level sent it back;
 * everything else is revised where it was reviewed.
 *
 * One request per decision. The check runs under the same locks as the change (project, parent, subtask, design), so a
 * double click or a retry finds the first request and changes nothing.
 */
import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { TaskComment } from '../models/task-comment.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { TaskStatus } from '../models/task-status.model';
import { User } from '../models/user.model';
import { DeliverableApprovalState, Role, TaskActivityAction } from '../types';
import { changeAssignee, createActivityLog } from './task-activity.service';
import { TaskAccessContext, TaskAuthorizationService } from './task-authorization.service';
import {
  REOPEN_PROJECT_ARCHIVED,
  REOPEN_PROJECT_COMPLETED,
  revisionSourceRefusal,
} from './design-reopen-rules';
import { WITHDRAWN_NO_REVISION } from './design-withdrawal-rules';
import { lockOpenProject } from './project-lock';
import { addAssigneeToTeam } from './project-member.service';
import {
  REVISION_ALREADY,
  REVISION_ASSIGNEE_INACTIVE,
  REVISION_ASSIGNEE_REQUIRED,
  REVISION_NEWER_VERSION,
  REVISION_NOT_RETURNED,
  REVISION_ON_DESIGN,
  REVISION_REVIEW_OPEN,
  isRevisionOpen,
} from './revision-rules';
import {
  DesignOrigin,
  REVISION_REQUESTED,
  RevisionEntry,
  designOrigins,
  revisionEntries,
  revisionEntriesByTask,
} from './revision-ledger';
import {
  notifyAssignmentRemoved,
  notifySubtaskAssigned,
  notifyTaskAssigned,
  notifyTaskDecision,
} from './task-notifications.service';
import { sendTaskBackInTransaction } from './task-review.service';
import { assertAssigneeEligible, listSubtaskAssignees } from './task-subtask.service';
import { PROJECT_ARCHIVED_DECISIONS, PROJECT_ARCHIVED_LOCKED, PROJECT_COMPLETED_LOCKED } from './task-status-rules';
import { mayOpenSubtask, subtaskScope } from './task-visibility';
import { canAssignTo, getAssignableUsers } from './user.service';

const taskAuthorization = new TaskAuthorizationService();

const SENT_BACK: ReadonlyArray<DeliverableApprovalState | null> = [
  DeliverableApprovalState.REJECTED,
  DeliverableApprovalState.CHANGES_REQUESTED,
];

export interface AssignmentRights {
  /** May decide who does this work: whoever manages it, or the parent task's assignee for a subtask. */
  allowed: boolean;
  managesTask: boolean;
  /** Subtasks: the assignee of the parent task, who may also take the work over personally. */
  parentAssignee: boolean;
}

/** Who may reassign or reopen this work. The person doing it has no such right over their own work. */
export async function assignmentRights(
  userRole: Role,
  userId: number,
  organizationId: string,
  work: Task,
): Promise<AssignmentRights> {
  if (!work.parentTaskId) {
    const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId: work.id });
    const allowed = !ctx.projectArchived && taskAuthorization.canAssignTask(ctx);
    return { allowed, managesTask: allowed, parentAssignee: false };
  }
  const parent = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId: work.parentTaskId });
  if (parent.projectCompleted || parent.projectArchived) {
    return { allowed: false, managesTask: false, parentAssignee: parent.isAssignee };
  }
  const managesTask = taskAuthorization.canManageSubtasks(parent);
  return { allowed: managesTask || parent.isAssignee, managesTask, parentAssignee: parent.isAssignee };
}

/** People this viewer may give the work to. */
export async function assignablePeople(
  userRole: Role,
  userId: number,
  organizationId: string,
  work: Task,
  rights: AssignmentRights,
): Promise<Array<{ id: number; name: string }>> {
  if (!rights.allowed) return [];
  if (!work.parentTaskId) {
    const users = await getAssignableUsers(organizationId, userId, userRole);
    return users.map((u) => ({ id: u.id, name: u.name }));
  }
  const people = await listSubtaskAssignees(userRole, userId, organizationId, work.parentTaskId);
  if (rights.parentAssignee && !people.some((p) => p.id === userId)) {
    const self = await User.findOne({ where: { id: userId, organizationId, status: 'ACTIVE' }, attributes: ['id', 'name'] });
    if (self) people.push({ id: self.id, name: self.name });
  }
  return people;
}

/** The sent-back decision a task-level revision answers: the last time this work was returned. */
async function lastReturn(organizationId: string, taskId: string, tx?: Transaction): Promise<TaskActivityLog | null> {
  const logs = await TaskActivityLog.findAll({
    where: { organizationId, taskId, action: TaskActivityAction.STATUS_CHANGED },
    order: [['createdAt', 'DESC']],
    transaction: tx,
  });
  const last = logs.find((l) =>
    ['SUBMITTED_FOR_REVIEW', 'REJECTED', 'APPROVED'].includes(String((l.details as { transition?: unknown } | null)?.transition)),
  );
  return last && (last.details as { transition?: unknown }).transition === 'REJECTED' ? last : null;
}

const reasonOf = (log: TaskActivityLog | null): string | null => {
  const reason = (log?.details as { reason?: unknown } | null)?.reason;
  return typeof reason === 'string' && reason.trim() ? reason : null;
};

/** A completed parent was explicitly reopened, with no subsequent submission/approval. */
export async function reopenedParentReturn(organizationId: string, task: Task, tx?: Transaction) {
  if (task.parentTaskId) return null;
  const status = await TaskStatus.findOne({ where: { id: task.statusId, organizationId }, transaction: tx });
  if (status?.isCompleted || (status?.name ?? '').trim().toLowerCase() === 'under review') return null;
  const log = await lastReturn(organizationId, task.id, tx);
  return (log?.details as { reopened?: boolean } | null)?.reopened === true ? log : null;
}

export interface RevisionInput {
  /** The sent-back design to revise. Left out for work that was sent back as a whole. */
  deliverableId?: string | null;
  versionId?: string | null;
  /** Left out to keep the current assignee. */
  assigneeId?: number | null;
  instructions?: string | null;
}

export interface RevisionResult {
  /** The task or subtask that was reopened: always an existing one. */
  taskId: string;
  assigneeId: number;
  round: number;
  /** False when this revision had already been requested: nothing changed. */
  created: boolean;
}

export async function requestRevision(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  input: RevisionInput,
): Promise<RevisionResult> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  if (!taskAuthorization.canViewTask(ctx) && !ctx.parentAssignee) throw new Error('Forbidden');
  if (ctx.projectCompleted) throw new Error(REOPEN_PROJECT_COMPLETED);
  if (ctx.projectArchived) throw new Error(REOPEN_PROJECT_ARCHIVED);
  const reviewed = ctx.task!;
  const instructions = input.instructions?.trim() || null;

  const outcome = await sequelize.transaction(async (tx: Transaction) => {
    try {
      await lockOpenProject(organizationId, reviewed.projectId, tx, { decision: true });
    } catch (err) {
      if (err instanceof Error && err.message === PROJECT_COMPLETED_LOCKED) throw new Error(REOPEN_PROJECT_COMPLETED);
      if (err instanceof Error && [PROJECT_ARCHIVED_LOCKED, PROJECT_ARCHIVED_DECISIONS].includes(err.message)) {
        throw new Error(REOPEN_PROJECT_ARCHIVED);
      }
      throw err;
    }
    // Parent before subtask, the order every other change takes.
    if (reviewed.parentTaskId) await lockRow(organizationId, reviewed.parentTaskId, tx);
    const locked = await lockRow(organizationId, taskId, tx);

    const target = input.deliverableId
      ? await designTarget(organizationId, locked, input.deliverableId, input.versionId ?? null, tx)
      : await wholeTarget(organizationId, locked, tx);
    const { work, trigger } = target;
    if (target.reopenedParentAssigneeOnly && locked.assigneeId !== userId) throw new Error('Forbidden');

    // Read while the rows are locked, so a reassignment made meanwhile is seen.
    const rights = await assignmentRights(userRole, userId, organizationId, work);
    if (!rights.allowed) throw new Error('Forbidden');

    const entries = await revisionEntries(organizationId, work.id, tx);
    const earlier = entries.find((e) => e.trigger === trigger);
    const assigneeId = input.assigneeId ?? work.assigneeId;
    if (earlier) {
      if (assigneeId === null || assigneeId !== work.assigneeId) throw new Error(REVISION_ALREADY);
      return { taskId: work.id, assigneeId, round: earlier.round, created: false as const };
    }
    if (target.refusal) throw new Error(target.refusal);
    if (assigneeId === null) throw new Error(REVISION_ASSIGNEE_REQUIRED);
    await assertMayDoIt(assigneeId, work, rights);

    const previousAssigneeId = work.assigneeId;
    await changeAssignee(work, assigneeId, userId, tx);

    const status = await TaskStatus.findOne({ where: { id: work.statusId, organizationId }, transaction: tx });
    const reopened = status?.isCompleted === true;
    const notes = [target.feedback, instructions].filter((n): n is string => !!n);
    // Work sent back by its own review is already waiting for its assignee. Anything else (a finished subtask whose design
    // a later review rejected, above all) goes back now, in the way every send-back does.
    const sendBack = target.sendBack;
    if (sendBack) {
      await sendTaskBackInTransaction(tx, {
        organizationId,
        task: work,
        userId,
        reason: notes.join('\n\n') || 'Revision requested',
        stage: 'manager',
        reopened,
        fromStatusId: work.statusId,
        fromName: status?.name ?? null,
      });
    } else if (instructions) {
      await TaskComment.create({ organizationId, taskId: work.id, userId, comment: instructions }, { transaction: tx });
    }

    const round = entries.filter((e) => e.deliverableId === target.deliverableId).length + 1;
    const details = {
      type: REVISION_REQUESTED,
      trigger,
      round,
      deliverableId: target.deliverableId,
      versionId: target.versionId,
      versionNumber: target.versionNumber,
      decision: target.decision,
      decidedBy: target.decidedBy,
      feedback: target.feedback,
      instructions,
      previousAssigneeId,
      assigneeId,
      reopened,
    };
    await createActivityLog(organizationId, work.id, userId, TaskActivityAction.UPDATED, details, tx);
    if (work.id !== reviewed.id) {
      // The task whose review asked for it shows it too. Naming the subtask keeps it from people who may not open that.
      await createActivityLog(
        organizationId,
        reviewed.id,
        userId,
        TaskActivityAction.UPDATED,
        { type: REVISION_REQUESTED, subtaskId: work.id, deliverableId: input.deliverableId, versionNumber: target.versionNumber },
        tx,
      );
    }
    return {
      taskId: work.id,
      assigneeId,
      round,
      created: true as const,
      previousAssigneeId,
      subtask: !!work.parentTaskId,
      sentBack: sendBack,
      reopened,
      reason: notes.join('\n\n') || null,
    };
  });

  if (outcome.created) {
    const { invalidateReviewObligations } = await import('./approval-obligations');
    invalidateReviewObligations(organizationId);
    if (outcome.previousAssigneeId !== outcome.assigneeId) {
      const tell = outcome.subtask ? notifySubtaskAssigned : notifyTaskAssigned;
      void addAssigneeToTeam(organizationId, reviewed.projectId, outcome.assigneeId, userId).finally(() =>
        tell(organizationId, outcome.taskId, outcome.assigneeId, userId),
      );
      if (outcome.previousAssigneeId !== null) {
        void notifyAssignmentRemoved(organizationId, outcome.taskId, outcome.previousAssigneeId, userId);
      }
    } else if (outcome.sentBack) {
      void notifyTaskDecision(organizationId, outcome.taskId, userId, outcome.reopened ? 'REOPENED' : 'REJECTED', outcome.reason);
    }
  }
  return { taskId: outcome.taskId, assigneeId: outcome.assigneeId, round: outcome.round, created: outcome.created };

  async function assertMayDoIt(assigneeId: number, work: Task, rights: AssignmentRights): Promise<void> {
    const active = await User.findOne({ where: { id: assigneeId, organizationId, status: 'ACTIVE' }, attributes: ['id'] });
    if (assigneeId === work.assigneeId) {
      if (!active) throw new Error(REVISION_ASSIGNEE_INACTIVE);
      return;
    }
    if (work.parentTaskId) {
      if (rights.parentAssignee && assigneeId === userId && active) return;
      await assertAssigneeEligible(organizationId, assigneeId, userId, userRole, {
        managesTask: rights.managesTask,
        projectId: work.projectId,
      });
      return;
    }
    if (!active || !(await canAssignTo(organizationId, userId, userRole, assigneeId))) {
      throw new Error('Assignee not found in your organization');
    }
  }
}

interface RevisionTarget {
  reopenedParentAssigneeOnly?: boolean;
  work: Task;
  trigger: string;
  /** Why it may not be revised now, checked after the request is known not to be a retry. */
  refusal: string | null;
  sendBack: boolean;
  deliverableId: string | null;
  versionId: string | null;
  versionNumber: number | null;
  decision: string | null;
  decidedBy: number | null;
  feedback: string | null;
}

async function lockRow(organizationId: string, taskId: string, tx: Transaction): Promise<Task> {
  const task = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
  if (!task) throw new Error('Task not found');
  return task;
}

async function statusFacts(task: Task, tx: Transaction): Promise<{ name: string; completed: boolean }> {
  const status = await TaskStatus.findOne({ where: { id: task.statusId }, attributes: ['name', 'isCompleted'], transaction: tx });
  return { name: (status?.name ?? '').trim().toLowerCase(), completed: status?.isCompleted === true };
}

/** A sent-back design, on the task it was reviewed on or on the subtask it came from. */
async function designTarget(
  organizationId: string,
  reviewed: Task,
  deliverableId: string,
  versionId: string | null,
  tx: Transaction,
): Promise<RevisionTarget> {
  const lockDesign = (id: string, taskId: string) =>
    TaskDeliverable.findOne({ where: { id, taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
  const design = await lockDesign(deliverableId, reviewed.id);
  if (!design) throw new Error('Deliverable not found');
  if (design.withdrawnAt !== null) throw new Error(WITHDRAWN_NO_REVISION);
  const version = await TaskDeliverableVersion.findOne({
    where: versionId
      ? { id: versionId, deliverableId, organizationId }
      : { deliverableId, organizationId, versionNumber: design.latestVersionNumber },
    transaction: tx,
  });
  if (!version) throw new Error('Version not found');
  const refusal = revisionSourceRefusal({
    deliverableStatus: design.approvalStatus,
    versionStatus: version.approvalStatus,
    isLatest: version.versionNumber === design.latestVersionNumber,
  });
  const decision = {
    trigger: version.id,
    decision: version.approvalStatus,
    decidedBy: version.decidedBy,
    feedback: version.decisionComment,
  };

  const origin = (await designOrigins(organizationId, reviewed.id, [design], tx)).get(design.id);
  if (origin) {
    const reopening = version.versionNumber === design.latestVersionNumber
      && version.approvalStatus === DeliverableApprovalState.APPROVED
      ? await reopenedParentReturn(organizationId, reviewed, tx) : null;
    const work = await lockRow(organizationId, origin.subtaskId, tx);
    const source = await lockDesign(origin.deliverableId, origin.subtaskId);
    if (!source) throw new Error('Deliverable not found');
    const superseded = (source.latestVersionNumber ?? 0) > origin.versionNumber;
    return {
      ...decision,
      ...(reopening ? { trigger: `${reopening.id}:${version.id}`, decision: 'CHANGES_REQUESTED', feedback: reasonOf(reopening), reopenedParentAssigneeOnly: true } : {}),
      work,
      refusal: (reopening ? null : refusal) ?? (source.withdrawnAt !== null ? WITHDRAWN_NO_REVISION : superseded ? REVISION_NEWER_VERSION : null),
      sendBack: true,
      deliverableId: source.id,
      versionId: origin.versionId,
      versionNumber: origin.versionNumber,
    };
  }
  const status = await statusFacts(reviewed, tx);
  return {
    ...decision,
    work: reviewed,
    refusal: refusal ?? (status.name === 'under review' ? REVISION_REVIEW_OPEN : null),
    // A subtask completed some other way is reopened; a completed task stays the Owner's to reopen.
    sendBack: status.completed && !!reviewed.parentTaskId,
    deliverableId: design.id,
    versionId: version.id,
    versionNumber: version.versionNumber,
  };
}

interface WholeReturn {
  /** The decision answered, or null when there is none to answer. */
  log: TaskActivityLog | null;
  refusal: string | null;
  sendBack: boolean;
}

/**
 * The decision a revision of the whole work answers: its own send-back, or, for a finished subtask, the send-back of its
 * parent task. When a design was what was sent back, the revision is requested on that design, so that its next version is
 * required.
 */
async function wholeReturn(organizationId: string, work: Task, tx?: Transaction): Promise<WholeReturn> {
  const statusOf = async (task: Task) => {
    const status = await TaskStatus.findOne({ where: { id: task.statusId }, attributes: ['name', 'isCompleted'], transaction: tx });
    return { underReview: (status?.name ?? '').trim().toLowerCase() === 'under review', completed: status?.isCompleted === true };
  };
  const none: WholeReturn = { log: null, refusal: REVISION_NOT_RETURNED, sendBack: false };
  const own = await statusOf(work);
  if (own.underReview) return { ...none, refusal: REVISION_REVIEW_OPEN };
  if (!own.completed) {
    const log = await lastReturn(organizationId, work.id, tx);
    if (!log) return none;
    const byDesign = (log.details as { source?: unknown } | null)?.source === 'DESIGN';
    return { log, refusal: byDesign ? REVISION_ON_DESIGN : null, sendBack: false };
  }
  // A completed task is reopened by the Owner, as before. A finished subtask follows its parent.
  if (!work.parentTaskId) return none;
  const parent = await Task.findOne({ where: { id: work.parentTaskId, organizationId }, transaction: tx });
  if (!parent) return none;
  const above = await statusOf(parent);
  const log = above.underReview || above.completed ? null : await lastReturn(organizationId, parent.id, tx);
  if (!log) return none;
  const rejected = await TaskDeliverable.findAll({
    where: {
      organizationId,
      taskId: parent.id,
      withdrawnAt: null,
      approvalStatus: { [Op.in]: [DeliverableApprovalState.REJECTED, DeliverableApprovalState.CHANGES_REQUESTED] },
    },
    transaction: tx,
  });
  const origins = await designOrigins(organizationId, parent.id, rejected, tx);
  const byDesign = [...origins.values()].some((o) => o.subtaskId === work.id);
  return { log, refusal: byDesign ? REVISION_ON_DESIGN : null, sendBack: true };
}

/** Work sent back as a whole, with or without designs; or a finished subtask whose parent task was sent back. */
async function wholeTarget(organizationId: string, work: Task, tx: Transaction): Promise<RevisionTarget> {
  const { log, refusal, sendBack } = await wholeReturn(organizationId, work, tx);
  // A request made since that decision is the answer to it: a retry finds it instead of opening another round.
  const last = log && !sendBack ? (await revisionEntries(organizationId, work.id, tx)).pop() : undefined;
  const answered = last && log && last.at >= log.createdAt ? last.trigger : null;
  return {
    work,
    trigger: answered ?? log?.id ?? '',
    refusal,
    sendBack,
    deliverableId: null,
    versionId: null,
    versionNumber: null,
    decision: 'REJECTED',
    decidedBy: log?.userId ?? null,
    feedback: reasonOf(log),
  };
}

export interface DesignRevisionState {
  historicalApproval?: boolean;
  canRequestRevision: boolean;
  /** The design comes from a subtask and is corrected there. */
  fromSubtask: boolean;
  originSubtaskId: string | null;
  /** The revision this design is waiting for, until its corrected version is submitted. */
  revisionRequest: {
    at: Date;
    round: number;
    versionNumber: number | null;
    feedback: string | null;
    instructions: string | null;
    /** The decision that opened this round: the design's own rejection, or a higher level's. Drives the effective status. */
    decision: string | null;
  } | null;
}

/** The revision state of each design, as this viewer may know it. `requestRevision` checks the same rules again. */
export async function designRevisionStates(
  ctx: TaskAccessContext,
  userRole: Role,
  userId: number,
  organizationId: string,
  designs: TaskDeliverable[],
): Promise<Map<string, DesignRevisionState>> {
  const states = new Map<string, DesignRevisionState>();
  const task = ctx.task;
  if (!task || designs.length === 0) return states;
  const origins = await designOrigins(organizationId, task.id, designs);
  const subtaskIds = [...new Set([...origins.values()].map((o) => o.subtaskId))];
  const [entries, subtasks, sources, status, scope] = await Promise.all([
    revisionEntriesByTask(organizationId, [task.id, ...subtaskIds]),
    subtaskIds.length > 0 ? Task.findAll({ where: { organizationId, id: { [Op.in]: subtaskIds } } }) : Promise.resolve<Task[]>([]),
    origins.size > 0
      ? TaskDeliverable.findAll({ where: { organizationId, id: { [Op.in]: [...origins.values()].map((o) => o.deliverableId) } } })
      : Promise.resolve<TaskDeliverable[]>([]),
    TaskStatus.findOne({ where: { id: task.statusId, organizationId }, attributes: ['name', 'isCompleted'] }),
    origins.size > 0 ? subtaskScope(userRole, userId, organizationId) : null,
  ]);
  const open = !ctx.projectCompleted && !ctx.projectArchived;
  const reopening = open ? await reopenedParentReturn(organizationId, task) : null;
  const underReview = (status?.name ?? '').trim().toLowerCase() === 'under review';
  const rightsOf = new Map<string, Promise<AssignmentRights>>();
  const mayReassign = async (work: Task) => {
    const known = rightsOf.get(work.id) ?? assignmentRights(userRole, userId, organizationId, work);
    rightsOf.set(work.id, known);
    return (await known).allowed;
  };

  for (const design of designs) {
    const origin: DesignOrigin | undefined = origins.get(design.id);
    const work = origin ? subtasks.find((s) => s.id === origin.subtaskId) : task;
    const revised = origin ? sources.find((d) => d.id === origin.deliverableId) : design;
    const own: RevisionEntry[] = work && revised ? (entries.get(work.id) ?? []).filter((e) => e.deliverableId === revised.id) : [];
    const current = [...own].reverse().find((e) => isRevisionOpen(e, revised)
      || (!!origin && e.versionNumber === origin.versionNumber)) ?? null;
    // Answered on the subtask, but the correction has not been added here yet: the design is still to be revised here.
    const answered = !!origin && (revised?.latestVersionNumber ?? 0) > origin.versionNumber;
    const candidate =
      open &&
      !!work &&
      !!revised &&
      design.withdrawnAt === null &&
      revised.withdrawnAt === null &&
      (SENT_BACK.includes(design.approvalStatus) || (!!origin && !!reopening && ctx.isAssignee && design.approvalStatus === DeliverableApprovalState.APPROVED)) &&
      !current &&
      !answered &&
      (!!origin || (!underReview && (status?.isCompleted !== true || !!task.parentTaskId)));
    const mayKnow = !origin || (!!work && (mayOpenSubtask(scope, work) || ctx.isAssignee));
    states.set(design.id, {
      historicalApproval: !!reopening && !current && design.approvalStatus === DeliverableApprovalState.APPROVED,
      canRequestRevision: candidate && work ? await mayReassign(work) : false,
      fromSubtask: !!origin,
      originSubtaskId: origin && mayKnow ? origin.subtaskId : null,
      revisionRequest:
        current && mayKnow
          ? {
              at: current.at,
              round: current.round,
              versionNumber: current.versionNumber,
              feedback: current.feedback,
              instructions: current.instructions,
              decision: current.decision,
            }
          : null,
    });
  }
  return states;
}

/** Whether this viewer may ask for a revision of the work as a whole now (no particular design). */
export async function mayReviseWhole(organizationId: string, work: Task, rights: AssignmentRights): Promise<boolean> {
  if (!rights.allowed) return false;
  const { log, refusal, sendBack } = await wholeReturn(organizationId, work);
  if (!log || refusal) return false;
  const last = (await revisionEntries(organizationId, work.id)).pop();
  return sendBack ? last?.trigger !== log.id : !last || last.at < log.createdAt;
}
