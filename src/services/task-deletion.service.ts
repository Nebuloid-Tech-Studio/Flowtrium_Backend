import { Op, Transaction } from 'sequelize';
import { Task } from '../models/task.model';
import { TaskComment } from '../models/task-comment.model';
import { TaskAttachment } from '../models/task-attachment.model';
import { TaskMember } from '../models/task-member.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { DeliverableVersionAnnotation } from '../models/task-deliverable-annotation.model';
import { Notification } from '../models/notification.model';
import { getOrganizationStorageProvider } from './storage.service';
import { isPrivateKey, removeUnreferencedDesignFiles } from './design-storage';

/**
 * Permanently removes the given tasks, their subtasks and everything attached to them.
 * Runs inside the caller's transaction and returns the stored file keys to delete once it commits.
 */
export async function destroyTasksWithDependents(
  tx: Transaction,
  organizationId: string,
  taskIds: string[],
): Promise<string[]> {
  if (taskIds.length === 0) return [];

  const subtasks = await Task.findAll({
    where: { organizationId, parentTaskId: { [Op.in]: taskIds } },
    attributes: ['id'],
    transaction: tx,
  });
  const ids = [...new Set([...taskIds, ...subtasks.map((s) => s.id)])];
  const taskWhere = { taskId: { [Op.in]: ids } };

  const attachments = await TaskAttachment.findAll({
    where: taskWhere,
    attributes: ['storageKey'],
    transaction: tx,
  });

  const deliverables = await TaskDeliverable.findAll({
    where: taskWhere,
    attributes: ['id'],
    transaction: tx,
  });
  const deliverableIds = deliverables.map((d) => d.id);
  // Privately stored design files, drafts among them, go with their task.
  const privateKeys: string[] = [];
  if (deliverableIds.length > 0) {
    const versions = await TaskDeliverableVersion.findAll({
      where: { deliverableId: { [Op.in]: deliverableIds } },
      attributes: ['id', 'storageKey'],
      transaction: tx,
    });
    privateKeys.push(...versions.map((v) => v.storageKey).filter((k): k is string => isPrivateKey(k)));
    const versionIds = versions.map((v) => v.id);
    if (versionIds.length > 0) {
      await DeliverableVersionAnnotation.destroy({
        where: { versionId: { [Op.in]: versionIds } },
        transaction: tx,
      });
    }
    await TaskDeliverableVersion.destroy({
      where: { deliverableId: { [Op.in]: deliverableIds } },
      transaction: tx,
    });
    await TaskDeliverable.destroy({ where: { id: { [Op.in]: deliverableIds } }, transaction: tx });
  }

  await TaskComment.destroy({ where: taskWhere, transaction: tx });
  await TaskAttachment.destroy({ where: taskWhere, transaction: tx });
  await TaskMember.destroy({ where: taskWhere, transaction: tx });
  await TaskActivityLog.destroy({ where: taskWhere, transaction: tx });
  await Notification.destroy({ where: taskWhere, transaction: tx });
  await Task.destroy({ where: { id: { [Op.in]: ids } }, transaction: tx });

  return [...attachments.map((a) => a.storageKey).filter((key): key is string => !!key), ...privateKeys];
}

/** Deletes stored files after their database rows are gone. A failed file delete is logged, not raised. */
export async function removeStoredFiles(organizationId: string, storageKeys: string[]): Promise<void> {
  if (storageKeys.length === 0) return;
  // A private design file may be shared with an integrated copy on a task that remains.
  await removeUnreferencedDesignFiles(
    organizationId,
    storageKeys.filter(isPrivateKey).map((storageKey) => ({ storageKey, driveFileId: null })),
  );
  const others = storageKeys.filter((key) => !isPrivateKey(key));
  if (others.length === 0) return;
  const provider = await getOrganizationStorageProvider(organizationId);
  await Promise.all(
    others.map((key) =>
      provider.remove(key).catch((err: unknown) => console.error('Failed to remove stored file:', err)),
    ),
  );
}
