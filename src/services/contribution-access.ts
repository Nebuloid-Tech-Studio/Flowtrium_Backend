/**
 * What someone keeps after their work is given to another person: reading the versions they made or submitted themselves.
 * Nothing else on the task, no later version, and only while they still belong to the project (the organization is checked
 * at sign-in). It never grants a change.
 */
import { Op } from 'sequelize';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import type { TaskAccessContext } from './task-authorization.service';

export async function ownContribution(
  ctx: TaskAccessContext,
  taskId: string,
  deliverableId: string,
  versionId: string,
): Promise<TaskDeliverableVersion | null> {
  if (!ctx.isProjectMember) return null;
  const { organizationId, userId } = ctx;
  const design = await TaskDeliverable.findOne({ where: { id: deliverableId, taskId, organizationId }, attributes: ['id'] });
  if (!design) return null;
  return TaskDeliverableVersion.findOne({
    where: { id: versionId, deliverableId, organizationId, [Op.or]: [{ uploadedBy: userId }, { submittedBy: userId }] },
  });
}
