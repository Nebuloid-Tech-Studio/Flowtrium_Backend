/**
 * The deadline invariant between a task and its subtasks: a subtask's deadline is never later than its parent task's
 * deadline. Subtasks cannot contain subtasks (createSubtask refuses that), so the invariant has one level.
 *
 * Deadlines are plain calendar dates (YYYY-MM-DD). They are compared as dates, never converted through UTC, so a deadline
 * on the same day is always allowed. A missing deadline on either side is not checked: a parent with no deadline has
 * nothing to exceed, and a subtask with no deadline has nothing to exceed the parent with. Existing records are not
 * changed by this rule; it applies when a deadline is set or moved.
 *
 * Locking: every write that changes one of these deadlines locks the project (shared), then the parent task (exclusive),
 * then the child. Writers always take locks in that order, so a parent and a subtask cannot be changed concurrently in a
 * way that breaks the invariant, and no two of them deadlock.
 */
import { Op, Transaction } from 'sequelize';
import { Project } from '../models/project.model';
import { Task } from '../models/task.model';

export const SUBTASK_AFTER_PARENT = 'Subtask deadline cannot be later than the parent task deadline.';

/** A rule refusal that the caller can show: maps to a 400 with this message. */
export class SubtaskDeadlineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SubtaskDeadlineError';
  }
}

/** The calendar date of a stored or submitted deadline, or null. */
export function dayOf(deadline: string | Date | null | undefined): string | null {
  if (!deadline) return null;
  if (deadline instanceof Date) return deadline.toISOString().slice(0, 10);
  return String(deadline).slice(0, 10);
}

/** Whether a deadline is unchanged, comparing calendar dates only. */
export function sameDay(a: string | Date | null | undefined, b: string | Date | null | undefined): boolean {
  return dayOf(a) === dayOf(b);
}

/** Why a subtask's deadline may not be set to this date, given its parent's deadline; null when it may. */
export function subtaskDeadlineRefusal(
  subtaskDeadline: string | null | undefined,
  parentDeadline: string | null | undefined,
): string | null {
  const sub = dayOf(subtaskDeadline);
  const parent = dayOf(parentDeadline);
  if (!sub || !parent) return null;
  return sub > parent ? SUBTASK_AFTER_PARENT : null;
}

/**
 * Why a parent's deadline may not be set to this date, given its subtasks; null when they all still fit. The message
 * names the first subtask that would be left after the new deadline, so the conflict can be fixed directly.
 */
export function parentDeadlineRefusal(
  newParentDeadline: string | null | undefined,
  subtasks: Array<{ title: string; deadline: string | null }>,
): string | null {
  const parent = dayOf(newParentDeadline);
  if (!parent) return null;
  const late = subtasks
    .filter((s) => dayOf(s.deadline) !== null && (dayOf(s.deadline) as string) > parent)
    .sort((a, b) => (dayOf(a.deadline) as string).localeCompare(dayOf(b.deadline) as string) || a.title.localeCompare(b.title));
  if (late.length === 0) return null;
  const first = late[0];
  const more = late.length > 1 ? ` (and ${late.length - 1} more)` : '';
  return (
    `The parent deadline cannot be earlier than the subtask "${first.title}", which is due ${dayOf(first.deadline)}${more}. ` +
    'Move that subtask deadline first.'
  );
}

/** Shared lock on the project, the first step of every deadline write. Not a completed-project check. */
export async function lockProjectForDeadlines(organizationId: string, projectId: string, tx: Transaction): Promise<void> {
  await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['id'],
    transaction: tx,
    lock: tx.LOCK.SHARE,
  });
}

/** Exclusive lock on the task row, then its current deadline. Used before any check that depends on that deadline. */
async function lockTaskDeadline(
  organizationId: string,
  taskId: string,
  tx: Transaction,
): Promise<{ id: string; title: string; deadline: string | null }> {
  const row = await Task.findOne({
    where: { id: taskId, organizationId },
    attributes: ['id', 'title', 'deadline'],
    transaction: tx,
    lock: tx.LOCK.UPDATE,
  });
  if (!row) {
    throw new Error('Task not found');
  }
  return { id: row.id, title: row.title, deadline: dayOf(row.deadline) };
}

/**
 * Throws unless a subtask may have this deadline under its parent. Locks the parent first, then checks the parent's
 * deadline as it is now. Call it inside the transaction that writes the subtask.
 */
export async function assertSubtaskWithinParent(
  organizationId: string,
  parentTaskId: string,
  subtaskDeadline: string | null | undefined,
  tx: Transaction,
): Promise<void> {
  const parent = await lockTaskDeadline(organizationId, parentTaskId, tx);
  const refusal = subtaskDeadlineRefusal(subtaskDeadline, parent.deadline);
  if (refusal) {
    throw new SubtaskDeadlineError(refusal);
  }
}

/**
 * Throws unless every subtask of this task still fits under the new deadline. Locks the task first, so a subtask written
 * at the same time waits for this decision. Subtasks are never shortened here: the parent change is refused instead.
 */
export async function assertParentCoversSubtasks(
  organizationId: string,
  taskId: string,
  newDeadline: string | null | undefined,
  tx: Transaction,
): Promise<void> {
  await lockTaskDeadline(organizationId, taskId, tx);
  const subtasks = await Task.findAll({
    where: { organizationId, parentTaskId: taskId, deadline: { [Op.ne]: null } },
    attributes: ['title', 'deadline'],
    transaction: tx,
  });
  const refusal = parentDeadlineRefusal(
    newDeadline,
    subtasks.map((s) => ({ title: s.title, deadline: dayOf(s.deadline) })),
  );
  if (refusal) {
    throw new SubtaskDeadlineError(refusal);
  }
}
