/**
 * Whether a task is waiting for revision. A rejection puts the task back to "Assigned", so its status alone looks like
 * a new assignment; the review history tells them apart. Task lists, subtask lists and the detail page all use this,
 * so they show the same stage and percentage.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';

export function isRevisionState(statusName: string | null | undefined, lastTransition: string | null): boolean {
  const name = (statusName ?? '').trim().toLowerCase();
  if (name === 'revision required') return true;
  return name === 'assigned' && lastTransition === 'REJECTED';
}

/** The ids, among these tasks, that are waiting for revision. */
export async function tasksNeedingRevision(
  organizationId: string,
  tasks: Array<{ id: string; statusName: string | null | undefined }>,
): Promise<Set<string>> {
  // Only an "Assigned" task needs its history read; the other statuses answer for themselves.
  const candidates = tasks.filter((t) => (t.statusName ?? '').trim().toLowerCase() === 'assigned').map((t) => t.id);
  const latest = new Map<string, string>();
  if (candidates.length > 0) {
    const rows = await sequelize.query<{ taskId: string; transition: string }>(
      `SELECT DISTINCT ON ("taskId") "taskId", "details"->>'transition' AS "transition"
         FROM "task_activity_logs"
        WHERE "organizationId" = :organizationId AND "taskId" IN (:taskIds)
          AND "details"->>'transition' IN ('SUBMITTED_FOR_REVIEW', 'REJECTED', 'APPROVED')
        ORDER BY "taskId", "createdAt" DESC`,
      { replacements: { organizationId, taskIds: candidates }, type: QueryTypes.SELECT },
    );
    for (const row of rows) latest.set(row.taskId, row.transition);
  }
  return new Set(
    tasks.filter((t) => isRevisionState(t.statusName, latest.get(t.id) ?? null)).map((t) => t.id),
  );
}
