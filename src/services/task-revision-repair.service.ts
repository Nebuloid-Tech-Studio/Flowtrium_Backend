import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { DeliverableApprovalState, TaskActivityAction } from '../types';
import { returnTaskForRevision } from './task-deliverable.service';
import { classifyStuckRevision, type StuckRevisionDecision } from './task-revision-classify';

/**
 * One-off historical repair for tasks left Under Review by a design decision made before the synchronization fix. It
 * reads the same stored state the live synchronization reads, and it only ever calls returnTaskForRevision, with the repair
 * flag. Nothing else about the task changes: the stored progress, the comments, the rejection reasons, the design history
 * and the existing audit entries are all left in place.
 */

export interface RevisionRepairRow {
  organizationId: string;
  taskId: string;
  title: string;
  statusName: string;
  storedProgress: number;
  blockingDeliverableId: string | null;
  decision: DeliverableApprovalState | null;
  versionNumber: number | null;
  decidedAt: Date | null;
  reviewerId: number | null;
  outcome: StuckRevisionDecision;
}

/** Loads one task's facts. Pass a transaction and the task row is locked, so the decision is made on settled state. */
async function loadRow(organizationId: string, taskId: string, tx?: Transaction): Promise<RevisionRepairRow | null> {
  const task = await Task.findOne({
    where: { id: taskId, organizationId },
    transaction: tx,
    lock: tx ? tx.LOCK.UPDATE : undefined,
  });
  if (!task) return null;

  const status = await TaskStatus.findByPk(task.statusId, { attributes: ['name', 'isCompleted'], transaction: tx });
  const deliverables = await TaskDeliverable.findAll({
    where: { organizationId, taskId, requiresApproval: true, withdrawnAt: null },
    transaction: tx,
  });
  const awaitingCount = deliverables.filter((d) => d.approvalStatus === DeliverableApprovalState.PENDING_APPROVAL).length;
  const blockingDeliverable = deliverables
    .filter((d) => d.approvalStatus === DeliverableApprovalState.REJECTED || d.approvalStatus === DeliverableApprovalState.CHANGES_REQUESTED)
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0] ?? null;

  const version = blockingDeliverable
    ? await TaskDeliverableVersion.findOne({
        where: { deliverableId: blockingDeliverable.id, versionNumber: blockingDeliverable.latestVersionNumber },
        transaction: tx,
      })
    : null;

  const statusLogs = await TaskActivityLog.findAll({
    where: { organizationId, taskId, action: TaskActivityAction.STATUS_CHANGED },
    attributes: ['createdAt', 'details'],
    transaction: tx,
  });
  const submissions = statusLogs
    .filter((log) => (log.details as { transition?: unknown } | null)?.transition === 'SUBMITTED_FOR_REVIEW')
    .map((log) => log.createdAt.getTime());
  const lastSubmittedAt = submissions.length > 0 ? new Date(Math.max(...submissions)) : null;

  const reviewerId = version?.decidedBy ?? null;
  const decidedAt = version?.decidedAt ?? null;
  const decision = blockingDeliverable?.approvalStatus ?? null;

  const outcome = classifyStuckRevision({
    underReview: status?.name.trim().toLowerCase() === 'under review',
    completed: status?.isCompleted === true,
    awaitingCount,
    blocking: blockingDeliverable && decision ? { status: decision, decidedAt } : null,
    lastSubmittedAt,
    reviewerId,
  });

  return {
    organizationId,
    taskId,
    title: task.title,
    statusName: status?.name ?? '',
    storedProgress: task.progress,
    blockingDeliverableId: blockingDeliverable?.id ?? null,
    decision,
    versionNumber: version?.versionNumber ?? null,
    decidedAt,
    reviewerId,
    outcome,
  };
}

/** Every task that is currently Under Review, with what the repair would do to it. Read only. */
export async function listRevisionRepairRows(options: { organizationId?: string; taskId?: string } = {}): Promise<RevisionRepairRow[]> {
  const tasks = await Task.findAll({
    where: {
      ...(options.organizationId ? { organizationId: options.organizationId } : {}),
      ...(options.taskId ? { id: options.taskId } : {}),
    },
    include: [
      {
        model: TaskStatus,
        as: 'taskStatus',
        attributes: ['id'],
        required: true,
        where: { name: { [Op.iLike]: 'under review' } },
      },
    ],
    attributes: ['id', 'organizationId'],
    order: [['organizationId', 'ASC'], ['id', 'ASC']],
  });

  const rows: RevisionRepairRow[] = [];
  for (const task of tasks) {
    const row = await loadRow(task.organizationId, task.id);
    if (row) rows.push(row);
  }
  return rows;
}

export type RepairResult = { repaired: true } | { repaired: false; reason: string };

/**
 * Repairs one task inside a transaction. The task row is locked and every condition is checked again on the locked state,
 * so running it twice, or against a task that was legitimately resubmitted in the meantime, changes nothing the second time.
 */
export async function repairRevisionTask(organizationId: string, taskId: string): Promise<RepairResult> {
  return sequelize.transaction<RepairResult>(async (tx) => {
    const row = await loadRow(organizationId, taskId, tx);
    if (!row) return { repaired: false, reason: 'TASK_NOT_FOUND' };
    if (!row.outcome.repair) return { repaired: false, reason: row.outcome.reason };
    if (row.reviewerId === null) return { repaired: false, reason: 'REVIEWER_UNKNOWN' };

    await returnTaskForRevision(organizationId, taskId, row.reviewerId, tx, { repair: true });
    return { repaired: true };
  });
}
