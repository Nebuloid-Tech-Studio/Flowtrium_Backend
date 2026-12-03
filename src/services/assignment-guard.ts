/**
 * Rights that come only from being the assignee end with a reassignment, including one saved while a request was running.
 * Permissions are read before a change takes its locks; this checks them again against the locked task. Pure.
 */
import type { TaskAccessContext } from './task-authorization.service';

export function assertStillAssignee(
  ctx: TaskAccessContext,
  locked: { assigneeId: number | null },
  /** The right being used. A person who holds it without being the assignee keeps it. */
  right: (ctx: TaskAccessContext) => boolean,
): void {
  if (!ctx.isAssignee || locked.assigneeId === ctx.userId) return;
  if (!right({ ...ctx, isAssignee: false })) {
    throw new Error('Forbidden');
  }
}
