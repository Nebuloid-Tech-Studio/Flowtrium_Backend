/**
 * What must be finished before a project can be completed. A completed project locks its tasks, so completing one with
 * work still open would strand that work: a task under review could no longer be decided.
 */
import { Op, Transaction } from 'sequelize';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { DeliverableApprovalState, TaskType } from '../types';

export const PROJECT_COMPLETION_BLOCKED = 'PROJECT_COMPLETION_BLOCKED';
export const PROJECT_ALREADY_COMPLETED = 'This project is already completed.';
export const NO_OPEN_PROJECT_STATUS =
  'This project cannot be reopened because every project status is marked completed. Add an open status in settings.';

export interface OpenWork {
  id: string;
  title: string;
  taskType: string;
  parentTaskId: string | null;
  status: string;
}

export interface OpenApproval {
  taskId: string;
  taskTitle: string;
  deliverableId: string;
  name: string;
}

export interface CompletionBlockers {
  /** Tasks and subtasks that are not completed. */
  tasks: OpenWork[];
  /** Submitted designs still waiting for a decision. */
  approvals: OpenApproval[];
}

export function hasBlockers(blockers: CompletionBlockers): boolean {
  return blockers.tasks.length > 0 || blockers.approvals.length > 0;
}

const NAMED = 3;

function counted(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function named(titles: string[]): string {
  const shown = titles.slice(0, NAMED).map((t) => `"${t}"`);
  const rest = titles.length - shown.length;
  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ');
}

/** One sentence per kind of open work, saying what to do about it. Pure. */
export function describeBlockers(blockers: CompletionBlockers): string {
  const parts: string[] = [];
  const topLevel = blockers.tasks.filter((t) => t.taskType !== TaskType.SUBTASK);
  const subtasks = blockers.tasks.filter((t) => t.taskType === TaskType.SUBTASK);
  if (topLevel.length > 0) {
    parts.push(`Complete ${counted(topLevel.length, 'task')}: ${named(topLevel.map((t) => t.title))}.`);
  }
  if (subtasks.length > 0) {
    parts.push(`Complete ${counted(subtasks.length, 'subtask')}: ${named(subtasks.map((t) => t.title))}.`);
  }
  if (blockers.approvals.length > 0) {
    parts.push(
      `Decide ${counted(blockers.approvals.length, 'design')} awaiting approval: ${named(
        blockers.approvals.map((a) => a.name),
      )}.`,
    );
  }
  return `This project can't be completed yet. ${parts.join(' ')}`;
}

export class ProjectCompletionBlockedError extends Error {
  public readonly code = PROJECT_COMPLETION_BLOCKED;

  constructor(public readonly blockers: CompletionBlockers) {
    super(describeBlockers(blockers));
    this.name = 'ProjectCompletionBlockedError';
  }
}

/**
 * The project's open work. With a transaction, the task rows are locked first, so a submission or decision cannot slip
 * in between this check and the completion.
 */
export async function projectCompletionBlockers(
  organizationId: string,
  projectId: string,
  transaction?: Transaction,
): Promise<CompletionBlockers> {
  if (transaction) {
    await Task.findAll({
      where: { organizationId, projectId },
      attributes: ['id'],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }
  const tasks = await Task.findAll({
    where: { organizationId, projectId },
    attributes: ['id', 'title', 'taskType', 'parentTaskId'],
    include: [{ model: TaskStatus, as: 'taskStatus', attributes: ['name', 'isCompleted'] }],
    order: [['createdAt', 'ASC']],
    transaction,
  });
  const rows = tasks.map((task) => task.toJSON() as any);

  const waiting =
    rows.length === 0
      ? []
      : await TaskDeliverable.findAll({
          where: {
            organizationId,
            taskId: { [Op.in]: rows.map((t) => t.id) },
            requiresApproval: true,
            withdrawnAt: null,
            approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
          },
          attributes: ['id', 'taskId', 'name'],
          transaction,
        });
  const titleOf = new Map<string, string>(rows.map((t) => [t.id, t.title]));

  return {
    tasks: rows
      .filter((t) => t.taskStatus?.isCompleted !== true)
      .map((t) => ({
        id: t.id,
        title: t.title,
        taskType: t.taskType,
        parentTaskId: t.parentTaskId,
        status: t.taskStatus?.name ?? 'Unknown',
      })),
    approvals: waiting.map((d) => ({
      taskId: d.taskId,
      taskTitle: titleOf.get(d.taskId) ?? '',
      deliverableId: d.id,
      name: d.name,
    })),
  };
}
