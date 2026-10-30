import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { TaskStatus } from '../models/task-status.model';

export const DEFAULT_TASK_STATUSES = [
  { name: 'Pending', description: 'Task has been created and is awaiting work', color: '#6B7280', sortOrder: 1, isDefault: true, isCompleted: false },
  { name: 'Assigned', description: 'Task has an assignee and is ready to start', color: '#3B82F6', sortOrder: 2, isDefault: false, isCompleted: false },
  { name: 'In Progress', description: 'Task is actively being worked on', color: '#F97316', sortOrder: 3, isDefault: false, isCompleted: false },
  { name: 'Under Review', description: 'Task is awaiting review or approval', color: '#8B5CF6', sortOrder: 4, isDefault: false, isCompleted: false },
  { name: 'Revision Required', description: 'Task requires revisions before it can be completed', color: '#EF4444', sortOrder: 5, isDefault: false, isCompleted: false },
  { name: 'Completed', description: 'Task has been completed', color: '#22C55E', sortOrder: 6, isDefault: false, isCompleted: true },
];

const ASSIGNED = DEFAULT_TASK_STATUSES[1];

export async function createDefaultTaskStatuses(
  organizationId: string,
  createdBy: number,
  transaction?: Transaction,
): Promise<TaskStatus[]> {
  return TaskStatus.bulkCreate(
    DEFAULT_TASK_STATUSES.map((s) => ({
      organizationId,
      name: s.name,
      description: s.description,
      color: s.color,
      sortOrder: s.sortOrder,
      isDefault: s.isDefault,
      isCompleted: s.isCompleted,
      isArchived: false,
      createdBy,
      updatedBy: null,
    })),
    { transaction },
  );
}

/**
 * Organizations created before "Assigned" existed get it placed right after their default
 * (Pending) status. Runs at startup and does nothing once every organization has it.
 */
export async function ensureAssignedTaskStatus(): Promise<number> {
  const defaults = await TaskStatus.findAll({ where: { isDefault: true }, order: [['sortOrder', 'ASC']] });
  const seen = new Set<string>();
  let added = 0;
  for (const pending of defaults) {
    if (seen.has(pending.organizationId)) continue;
    seen.add(pending.organizationId);
    const exists = await TaskStatus.findOne({
      where: { organizationId: pending.organizationId, name: { [Op.iLike]: ASSIGNED.name } },
    });
    if (exists) continue;
    await sequelize.transaction(async (t) => {
      await TaskStatus.increment('sortOrder', {
        by: 1,
        where: { organizationId: pending.organizationId, sortOrder: { [Op.gt]: pending.sortOrder } },
        transaction: t,
      });
      await TaskStatus.create(
        {
          organizationId: pending.organizationId,
          name: ASSIGNED.name,
          description: ASSIGNED.description,
          color: ASSIGNED.color,
          sortOrder: pending.sortOrder + 1,
          isDefault: false,
          isCompleted: false,
          isArchived: false,
          createdBy: pending.createdBy,
          updatedBy: null,
        },
        { transaction: t },
      );
    });
    added++;
  }
  return added;
}

/**
 * The status a task moves to when its assignee changes: Pending becomes Assigned when someone
 * is assigned, and Assigned goes back to Pending when nobody is. Otherwise the status is kept (null).
 */
export async function statusAfterAssignment(
  organizationId: string,
  currentStatusId: string,
  assigneeId: number | null,
): Promise<string | null> {
  const current = await TaskStatus.findOne({ where: { id: currentStatusId, organizationId } });
  if (!current) return null;
  if (assigneeId !== null && current.isDefault) {
    const assigned = await TaskStatus.findOne({
      where: { organizationId, name: { [Op.iLike]: ASSIGNED.name }, isArchived: false },
    });
    return assigned?.id ?? null;
  }
  if (assigneeId === null && current.name.toLowerCase() === ASSIGNED.name.toLowerCase()) {
    const pending = await TaskStatus.findOne({
      where: { organizationId, isDefault: true },
      order: [['sortOrder', 'ASC']],
    });
    return pending?.id ?? null;
  }
  return null;
}
