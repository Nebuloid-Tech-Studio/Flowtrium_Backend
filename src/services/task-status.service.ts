import { Transaction } from 'sequelize';
import { TaskStatus } from '../models/task-status.model';

export const DEFAULT_TASK_STATUSES = [
  { name: 'Pending', description: 'Task has been created and is awaiting work', color: '#6B7280', sortOrder: 1, isDefault: true, isCompleted: false },
  { name: 'In Progress', description: 'Task is actively being worked on', color: '#F97316', sortOrder: 2, isDefault: false, isCompleted: false },
  { name: 'Under Review', description: 'Task is awaiting review or approval', color: '#8B5CF6', sortOrder: 3, isDefault: false, isCompleted: false },
  { name: 'Revision Required', description: 'Task requires revisions before it can be completed', color: '#EF4444', sortOrder: 4, isDefault: false, isCompleted: false },
  { name: 'Completed', description: 'Task has been completed', color: '#22C55E', sortOrder: 5, isDefault: false, isCompleted: true },
];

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
