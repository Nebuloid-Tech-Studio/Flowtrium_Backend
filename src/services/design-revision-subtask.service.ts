/**
 * Revision subtasks made before a revision reopened the existing work (task-revision.service). They stay linked to the design
 * version they answered and are listed there. No new ones are created.
 */
import { Op } from 'sequelize';
import { DesignRevisionSubtask } from '../models/design-revision-subtask.model';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { mayOpenSubtask, subtaskScope } from './task-visibility';

const taskAuthorization = new TaskAuthorizationService();

export interface RevisionSubtaskRow {
  subtaskId: string;
  parentTaskId: string;
  versionId: string;
  title: string;
  status: string | null;
  deadline: string | null;
  assigneeId: number | null;
}

/** The revision subtasks answering this design, newest first, for the people who may open each one. */
export async function listRevisionSubtasks(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
): Promise<RevisionSubtaskRow[]> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }
  const links = await DesignRevisionSubtask.findAll({
    where: { organizationId, taskId, deliverableId },
    order: [['createdAt', 'DESC']],
  });
  if (links.length === 0) return [];
  const records = await Task.findAll({
    where: { organizationId, id: { [Op.in]: links.map((l) => l.subtaskId) } },
  });
  const scope = await subtaskScope(userRole, userId, organizationId);
  const statuses = await TaskStatus.findAll({ where: { organizationId } });
  const statusName = new Map(statuses.map((st) => [st.id, st.name]));
  const byId = new Map(records.map((r) => [r.id, r]));
  const rows: RevisionSubtaskRow[] = [];
  for (const link of links) {
    const record = byId.get(link.subtaskId);
    // A subtask the viewer may not open is not listed: its existence is not shown either.
    if (!record || !mayOpenSubtask(scope, record)) continue;
    rows.push({
      subtaskId: record.id,
      parentTaskId: taskId,
      versionId: link.versionId,
      title: record.title,
      status: statusName.get(record.statusId) ?? null,
      deadline: record.deadline,
      assigneeId: record.assigneeId,
    });
  }
  return rows;
}
