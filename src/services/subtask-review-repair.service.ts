import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { DeliverableApprovalState, TaskActivityAction, TaskType } from '../types';
import { createActivityLog, getUnderReviewStatus } from './task-activity.service';
import { classifySubtaskReviewRepair, type SubtaskReviewRepairDecision } from './subtask-review-repair-classify';

/**
 * One-off repair for subtasks whose design is still awaiting approval but whose status left Under Review (a generic edit
 * resent an older status). Restores Under Review with the same SUBMITTED_FOR_REVIEW entry a normal submission writes, marked
 * repair. Nothing else changes: designs, versions, comments, decisions and parent tasks are left as they are.
 */

export interface SubtaskReviewRepairRow {
  organizationId: string;
  subtaskId: string;
  parentTaskId: string | null;
  title: string;
  statusName: string;
  pendingDesignCount: number;
  submittedBy: number | null;
  outcome: SubtaskReviewRepairDecision;
}

const DECISION_ACTIONS = [
  TaskActivityAction.DELIVERABLE_APPROVED,
  TaskActivityAction.DELIVERABLE_REJECTED,
  TaskActivityAction.DELIVERABLE_CHANGES_REQUESTED,
];

async function loadRow(organizationId: string, subtaskId: string, tx?: Transaction): Promise<SubtaskReviewRepairRow | null> {
  const subtask = await Task.findOne({
    where: { id: subtaskId, organizationId },
    transaction: tx,
    lock: tx ? tx.LOCK.UPDATE : undefined,
  });
  if (!subtask) return null;

  const status = await TaskStatus.findByPk(subtask.statusId, { attributes: ['name', 'isCompleted'], transaction: tx });
  const pendingDesignCount = await TaskDeliverable.count({
    where: { organizationId, taskId: subtaskId, requiresApproval: true, withdrawnAt: null, approvalStatus: DeliverableApprovalState.PENDING_APPROVAL },
    transaction: tx,
  });

  const logs = await TaskActivityLog.findAll({
    where: {
      organizationId,
      taskId: subtaskId,
      [Op.or]: [
        { action: TaskActivityAction.STATUS_CHANGED },
        { action: DECISION_ACTIONS },
      ],
    },
    attributes: ['action', 'userId', 'createdAt', 'details'],
    transaction: tx,
  });

  const submissions = logs
    .filter((log) => log.action === TaskActivityAction.STATUS_CHANGED && (log.details as { transition?: unknown } | null)?.transition === 'SUBMITTED_FOR_REVIEW')
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const lastSubmission = submissions[0] ?? null;

  const decisionTimes = logs
    .filter((log) => {
      if (DECISION_ACTIONS.includes(log.action as TaskActivityAction)) return true;
      const transition = (log.details as { transition?: unknown } | null)?.transition;
      return transition === 'REJECTED' || transition === 'APPROVED';
    })
    .map((log) => log.createdAt.getTime());
  const lastDecisionAt = decisionTimes.length > 0 ? new Date(Math.max(...decisionTimes)) : null;

  const outcome = classifySubtaskReviewRepair({
    isSubtask: subtask.taskType === TaskType.SUBTASK && subtask.parentTaskId !== null,
    completed: status?.isCompleted === true,
    underReview: (status?.name ?? '').trim().toLowerCase() === 'under review',
    pendingDesignCount,
    lastSubmittedAt: lastSubmission?.createdAt ?? null,
    lastDecisionAt,
  });

  return {
    organizationId,
    subtaskId,
    parentTaskId: subtask.parentTaskId,
    title: subtask.title,
    statusName: status?.name ?? '',
    pendingDesignCount,
    submittedBy: lastSubmission?.userId ?? null,
    outcome,
  };
}

/** Every subtask with a design awaiting approval, with what the repair would do to it. Read only. */
export async function listSubtaskReviewRepairRows(options: { organizationId?: string; subtaskId?: string } = {}): Promise<SubtaskReviewRepairRow[]> {
  const pending = await TaskDeliverable.findAll({
    where: {
      ...(options.organizationId ? { organizationId: options.organizationId } : {}),
      requiresApproval: true,
      withdrawnAt: null,
      approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
    },
    attributes: ['organizationId', 'taskId'],
  });
  const seen = new Set<string>();
  const rows: SubtaskReviewRepairRow[] = [];
  for (const deliverable of pending) {
    const key = `${deliverable.organizationId}:${deliverable.taskId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (options.subtaskId && deliverable.taskId !== options.subtaskId) continue;
    const row = await loadRow(deliverable.organizationId, deliverable.taskId);
    if (row) rows.push(row);
  }
  return rows.sort((a, b) => `${a.organizationId}${a.subtaskId}`.localeCompare(`${b.organizationId}${b.subtaskId}`));
}

export type SubtaskRepairResult = { repaired: true } | { repaired: false; reason: string };

/** Repairs one subtask in a transaction. Every condition is checked again on the locked row, so a second run does nothing. */
export async function repairSubtaskReviewStatus(organizationId: string, subtaskId: string): Promise<SubtaskRepairResult> {
  return sequelize.transaction<SubtaskRepairResult>(async (tx) => {
    const row = await loadRow(organizationId, subtaskId, tx);
    if (!row) return { repaired: false, reason: 'SUBTASK_NOT_FOUND' };
    if (!row.outcome.repair) return { repaired: false, reason: row.outcome.reason };

    // The restored review is attributed to the person who submitted it. Without them the repair changes nothing.
    if (row.submittedBy === null) return { repaired: false, reason: 'SUBMITTER_UNKNOWN' };
    const submitter = row.submittedBy;

    const task = await Task.findOne({ where: { id: subtaskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
    const underReview = await getUnderReviewStatus(organizationId);
    if (!task) return { repaired: false, reason: 'SUBTASK_NOT_FOUND' };
    const fromStatusId = task.statusId;
    const fromName = row.statusName;
    await task.update({ statusId: underReview.id, updatedBy: submitter }, { transaction: tx });
    await createActivityLog(
      organizationId,
      subtaskId,
      submitter,
      TaskActivityAction.STATUS_CHANGED,
      {
        transition: 'SUBMITTED_FOR_REVIEW',
        stage: null,
        repair: true,
        fromStatusId,
        toStatusId: underReview.id,
        fromName,
        toName: underReview.name,
      },
      tx,
    );
    return { repaired: true };
  });
}
