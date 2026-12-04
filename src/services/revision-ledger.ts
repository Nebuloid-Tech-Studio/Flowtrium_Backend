/**
 * The record of revision requests. Each one is an entry in the task's own append-only history, on the task or subtask that
 * is revised, so a revision never creates another task. The entry names the design and the version it answers; the round is
 * answered by the next submitted version of that design. Rounds are derived from these entries and the version records,
 * not stored separately.
 */
import { Op, Transaction } from 'sequelize';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { TaskIntegration } from '../models/task-integration.model';
import { DeliverableApprovalState, TaskActivityAction } from '../types';
import { REVISION_UNANSWERED, isRevisionOpen } from './revision-rules';

export const REVISION_REQUESTED = 'REVISION_REQUESTED';
/** Written by "Return to Contributor", which opens a round in the same way. */
export const SUBTASK_RETURNED = 'SUBTASK_RETURNED';

export interface RevisionEntry {
  id: string;
  at: Date;
  by: number;
  /** The name of whoever asked, when their account was removed since. */
  formerActor: string | null;
  /** The design revised, or null for work sent back as a whole. */
  deliverableId: string | null;
  versionNumber: number | null;
  /** The decision answered: one round per trigger. */
  trigger: string | null;
  round: number;
  assigneeId: number | null;
  previousAssigneeId: number | null;
  decision: string | null;
  feedback: string | null;
  instructions: string | null;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const whole = (value: unknown): number | null => (typeof value === 'number' ? value : null);

/** The revisions requested on these tasks, oldest first, by task. */
export async function revisionEntriesByTask(
  organizationId: string,
  taskIds: string[],
  transaction?: Transaction,
): Promise<Map<string, RevisionEntry[]>> {
  const byTask = new Map<string, RevisionEntry[]>();
  if (taskIds.length === 0) return byTask;
  const rows = await TaskActivityLog.findAll({
    where: { organizationId, taskId: { [Op.in]: taskIds }, action: TaskActivityAction.UPDATED },
    order: [['createdAt', 'ASC']],
    transaction,
  });
  for (const row of rows) {
    const d = (row.details ?? {}) as Record<string, unknown>;
    if (d.type !== REVISION_REQUESTED && d.type !== SUBTASK_RETURNED) continue;
    // The parent task's own history mentions the request too; that mention names the subtask and is not a round.
    if (d.subtaskId !== undefined) continue;
    const entries = byTask.get(row.taskId) ?? [];
    entries.push({
      id: row.id,
      at: row.createdAt,
      by: row.userId,
      formerActor: text(d.formerActorName),
      deliverableId: text(d.deliverableId),
      versionNumber: whole(d.versionNumber),
      trigger: text(d.trigger),
      round: entries.filter((e) => e.deliverableId === text(d.deliverableId)).length + 1,
      assigneeId: whole(d.assigneeId) ?? whole(d.contributorId),
      previousAssigneeId: whole(d.previousAssigneeId) ?? whole(d.fromAssigneeId),
      decision: text(d.decision),
      feedback: text(d.feedback),
      instructions: text(d.instructions),
    });
    byTask.set(row.taskId, entries);
  }
  return byTask;
}

export async function revisionEntries(
  organizationId: string,
  taskId: string,
  transaction?: Transaction,
): Promise<RevisionEntry[]> {
  return (await revisionEntriesByTask(organizationId, [taskId], transaction)).get(taskId) ?? [];
}

/**
 * Refuses a submission that answers nothing: a requested revision has no corrected design, or every required design still
 * waiting was already decided and at least one was sent back (the review could then be neither approved nor sent back).
 * Called after the drafts are published, inside the submission's transaction.
 */
export async function assertRevisionsAnswered(organizationId: string, taskId: string, tx: Transaction): Promise<void> {
  const designs = await TaskDeliverable.findAll({ where: { organizationId, taskId, withdrawnAt: null }, transaction: tx });
  if (designs.length === 0) return;
  const byId = new Map(designs.map((d) => [d.id, d]));
  const entries = await revisionEntries(organizationId, taskId, tx);
  if (entries.some((e) => e.deliverableId !== null && isRevisionOpen(e, byId.get(e.deliverableId)))) {
    throw new Error(REVISION_UNANSWERED);
  }
  // Delegated corrections must be integrated before the parent can be resubmitted, even while its V1 stays approved.
  const origins = await designOrigins(organizationId, taskId, designs, tx);
  const sourceEntries = await revisionEntriesByTask(organizationId, [...new Set([...origins.values()].map((o) => o.subtaskId))], tx);
  for (const origin of origins.values()) {
    if ((sourceEntries.get(origin.subtaskId) ?? []).some((e) => e.deliverableId === origin.deliverableId && e.versionNumber === origin.versionNumber)) {
      throw new Error(REVISION_UNANSWERED);
    }
  }
  const required = designs.filter((d) => d.requiresApproval);
  const sentBack = required.some(
    (d) =>
      d.approvalStatus === DeliverableApprovalState.REJECTED ||
      d.approvalStatus === DeliverableApprovalState.CHANGES_REQUESTED,
  );
  const awaiting = required.some((d) => d.approvalStatus === DeliverableApprovalState.PENDING_APPROVAL);
  if (sentBack && !awaiting) {
    throw new Error(REVISION_UNANSWERED);
  }
}

/** Where a parent task's design comes from: the subtask's own design, and the version of it that was last reviewed here. */
export interface DesignOrigin {
  subtaskId: string;
  deliverableId: string;
  versionId: string;
  versionNumber: number;
}

/**
 * The subtask design each of these parent designs stands for. A subtask design has one identity; the parent keeps one
 * review record of it, with one entry per version, so the parent's decisions never overwrite the subtask's. A row of
 * task_integrations has the id of the parent version it created (older rows do not: theirs is always version 1).
 * A design whose latest submitted version was made on the parent itself has no origin: it is revised on the parent.
 */
export async function designOrigins(
  organizationId: string,
  parentTaskId: string,
  designs: Array<{ id: string; latestVersionNumber: number | null }>,
  transaction?: Transaction,
): Promise<Map<string, DesignOrigin>> {
  const origins = new Map<string, DesignOrigin>();
  const submitted = designs.filter((d) => d.latestVersionNumber !== null);
  if (submitted.length === 0) return origins;
  const links = await TaskIntegration.findAll({
    where: { organizationId, parentTaskId, deliverableId: { [Op.in]: submitted.map((d) => d.id) } },
    order: [['createdAt', 'ASC']],
    transaction,
  });
  if (links.length === 0) return origins;
  const [copies, sources] = await Promise.all([
    TaskDeliverableVersion.findAll({
      where: { organizationId, deliverableId: { [Op.in]: links.map((l) => l.deliverableId) } },
      attributes: ['id', 'deliverableId', 'versionNumber'],
      transaction,
    }),
    TaskDeliverableVersion.findAll({
      where: { organizationId, id: { [Op.in]: links.map((l) => l.sourceVersionId) } },
      attributes: ['id', 'deliverableId', 'versionNumber'],
      transaction,
    }),
  ]);
  for (const design of submitted) {
    const own = links.filter((l) => l.deliverableId === design.id);
    const latest = copies.find((v) => v.deliverableId === design.id && v.versionNumber === design.latestVersionNumber);
    if (!latest) continue;
    const link = own.find((l) => l.id === latest.id) ?? (latest.versionNumber === 1 ? own[0] : undefined);
    const source = link ? sources.find((v) => v.id === link.sourceVersionId) : undefined;
    if (!link || !source) continue;
    origins.set(design.id, {
      subtaskId: link.subtaskId,
      deliverableId: source.deliverableId,
      versionId: source.id,
      versionNumber: source.versionNumber,
    });
  }
  return origins;
}
