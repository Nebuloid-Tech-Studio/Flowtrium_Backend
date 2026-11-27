/**
 * Which design a design notification is about, so it can open that design's review page. Notifications do not store the
 * design; it is the one the same person last decided on, or commented on, when the notification was written.
 */
import { Op } from 'sequelize';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { DeliverableVersionAnnotation } from '../models/task-deliverable-annotation.model';

interface DesignNotification {
  id: string;
  type: string;
  taskId: string | null;
  actorId: number | null;
  createdAt: Date;
}

export async function designsFor(organizationId: string, rows: DesignNotification[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const row of rows) {
    if (!row.taskId || !row.actorId) continue;
    const designs = await TaskDeliverable.findAll({
      where: { organizationId, taskId: row.taskId },
      attributes: ['id'],
    });
    if (designs.length === 0) continue;
    const deliverableId = { [Op.in]: designs.map((d) => d.id) };

    if (row.type === 'DESIGN_DECISION') {
      const decided = await TaskDeliverableVersion.findOne({
        where: { organizationId, deliverableId, decidedBy: row.actorId, decidedAt: { [Op.lte]: row.createdAt } },
        attributes: ['deliverableId'],
        order: [['decidedAt', 'DESC']],
      });
      if (decided) found.set(row.id, decided.deliverableId);
      continue;
    }

    const versions = await TaskDeliverableVersion.findAll({
      where: { organizationId, deliverableId },
      attributes: ['id', 'deliverableId'],
    });
    if (versions.length === 0) continue;
    const comment = await DeliverableVersionAnnotation.findOne({
      where: {
        organizationId,
        versionId: { [Op.in]: versions.map((v) => v.id) },
        userId: row.actorId,
        createdAt: { [Op.lte]: row.createdAt },
      },
      attributes: ['versionId'],
      order: [['createdAt', 'DESC']],
    });
    const version = comment && versions.find((v) => v.id === comment.versionId);
    if (version) found.set(row.id, version.deliverableId);
  }
  return found;
}
