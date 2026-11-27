/**
 * Applies the plain-edit status rules (task-status-rules) to a stored task. The caller holds the task row lock, so an
 * upload, submission or decision cannot change the answer between the check and the write.
 */
import { Transaction } from 'sequelize';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { getRequiredDeliverableApprovalState } from './task-deliverable.service';
import { ReviewLog, reviewPhaseOf } from './task-review.service';
import { ReviewRequirementFacts, completionRefusal, statusChangeRefusal } from './task-status-rules';

export async function lockTaskForStatus(organizationId: string, taskId: string, tx: Transaction): Promise<Task> {
  const task = await Task.findOne({ where: { id: taskId, organizationId }, transaction: tx, lock: tx.LOCK.UPDATE });
  if (!task) {
    throw new Error('Task not found');
  }
  return task;
}

async function requirementFacts(
  organizationId: string,
  task: Task,
  tx: Transaction,
): Promise<ReviewRequirementFacts> {
  const current = await TaskStatus.findOne({ where: { id: task.statusId, organizationId }, transaction: tx });
  const logs = await TaskActivityLog.findAll({
    where: { organizationId, taskId: task.id },
    order: [['createdAt', 'ASC']],
    transaction: tx,
  });
  const gate = await getRequiredDeliverableApprovalState(organizationId, task.id, { transaction: tx });
  return {
    currentName: current?.name ?? '',
    currentCompleted: current?.isCompleted === true,
    reviewPhase: reviewPhaseOf(logs.map((log) => log.toJSON() as unknown as ReviewLog)),
    requiredDesigns: gate.requiredCount,
  };
}

/** Throws the reason when a plain edit may not move the task to this status. */
export async function assertStatusChangeAllowed(
  organizationId: string,
  task: Task,
  targetStatusId: string,
  tx: Transaction,
): Promise<void> {
  if (targetStatusId === task.statusId) return;
  const target = await TaskStatus.findOne({ where: { id: targetStatusId, organizationId }, transaction: tx });
  if (!target) {
    throw new Error('Task status not found in your organization');
  }
  const refusal = statusChangeRefusal({
    ...(await requirementFacts(organizationId, task, tx)),
    targetName: target.name,
    targetCompleted: target.isCompleted === true,
  });
  if (refusal) {
    throw new Error(refusal);
  }
}

/** A progress of 100 counts as done in project totals, so it is held to the same rules as completing. */
export async function assertCompletionAllowed(organizationId: string, task: Task, tx: Transaction): Promise<void> {
  const facts = await requirementFacts(organizationId, task, tx);
  if (facts.currentCompleted) return;
  const refusal = completionRefusal(facts);
  if (refusal) {
    throw new Error(refusal);
  }
}
