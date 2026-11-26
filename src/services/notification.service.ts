import { Op } from 'sequelize';
import { Notification } from '../models/notification.model';
import { User } from '../models/user.model';
import { UserPreference } from '../models/user-preference.model';
import { Task } from '../models/task.model';

export type NotificationType =
  | 'TASK_ASSIGNED'
  | 'REVIEW_REQUESTED'
  | 'TASK_APPROVED'
  | 'TASK_REJECTED'
  | 'TASK_REOPENED'
  | 'COMMENT_ADDED'
  | 'DESIGN_DECISION'
  | 'ADDED_TO_PROJECT'
  | 'DEADLINE_REMINDER'
  | 'MENTION'
  | 'PROJECT_UPDATED'
  | 'FILE_SHARED';

export const NOTIFICATION_TYPES: NotificationType[] = [
  'TASK_ASSIGNED',
  'REVIEW_REQUESTED',
  'TASK_APPROVED',
  'TASK_REJECTED',
  'TASK_REOPENED',
  'COMMENT_ADDED',
  'DESIGN_DECISION',
  'ADDED_TO_PROJECT',
  'DEADLINE_REMINDER',
  'MENTION',
  'PROJECT_UPDATED',
  'FILE_SHARED',
];

/** The subset of user ids who have muted this notification type. */
export async function mutedRecipients(userIds: number[], type: NotificationType): Promise<Set<number>> {
  if (userIds.length === 0) return new Set();
  const rows = await UserPreference.findAll({ where: { userId: userIds }, attributes: ['userId', 'mutedNotificationTypes'] });
  return new Set(rows.filter((r) => (r.mutedNotificationTypes ?? []).includes(type)).map((r) => r.userId));
}

interface NotifyInput {
  organizationId: string;
  recipients: (number | null | undefined)[];
  actorId?: number | null;
  type: NotificationType;
  title: string;
  message?: string | null;
  taskId?: string | null;
  projectId?: string | null;
}


export async function notify(input: NotifyInput): Promise<void> {
  try {
    const candidates = [...new Set(input.recipients)].filter(
      (id): id is number => typeof id === 'number' && id !== input.actorId,
    );
    const muted = await mutedRecipients(candidates, input.type);
    const recipients = candidates.filter((id) => !muted.has(id));
    if (recipients.length === 0) return;

    await Notification.bulkCreate(
      recipients.map((userId) => ({
        organizationId: input.organizationId,
        userId,
        actorId: input.actorId ?? null,
        type: input.type,
        title: input.title.slice(0, 255),
        message: input.message ?? null,
        taskId: input.taskId ?? null,
        projectId: input.projectId ?? null,
      })),
    );
  } catch (err) {
    console.error('Failed to save notification:', err);
  }
}

export async function listNotifications(userId: number, page = 1, limit = 20, unreadOnly = false) {
  const safePage = Math.max(1, page);
  const safeLimit = Math.min(50, Math.max(1, limit));

  const [{ rows, count }, unread] = await Promise.all([
    Notification.findAndCountAll({
      where: unreadOnly ? { userId, readAt: null } : { userId },
      order: [['createdAt', 'DESC']],
      limit: safeLimit,
      offset: (safePage - 1) * safeLimit,
    }),
    Notification.count({ where: { userId, readAt: null } }),
  ]);

  const actorIds = [...new Set(rows.map((n) => n.actorId).filter((id): id is number => id !== null))];
  const actors = actorIds.length
    ? await User.findAll({ where: { id: actorIds }, attributes: ['id', 'name'] })
    : [];
  const actorName = new Map(actors.map((u) => [u.id, u.name]));

  // A subtask notification points at the subtask. Its parent is read here so the link can open the subtask directly.
  const taskIds = [...new Set(rows.map((n) => n.taskId).filter((id): id is string => !!id))];
  const subtasks = taskIds.length
    ? await Task.findAll({ where: { id: taskIds, parentTaskId: { [Op.ne]: null } }, attributes: ['id', 'parentTaskId'] })
    : [];
  const parentOf = new Map(subtasks.map((t) => [t.id, t.parentTaskId]));

  return {
    notifications: rows.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      message: n.message,
      taskId: n.taskId,
      parentTaskId: n.taskId ? parentOf.get(n.taskId) ?? null : null,
      projectId: n.projectId,
      actorName: n.actorId ? actorName.get(n.actorId) ?? null : null,
      read: n.readAt !== null,
      createdAt: n.createdAt,
    })),
    unread,
    pagination: { page: safePage, limit: safeLimit, total: count, totalPages: Math.ceil(count / safeLimit) },
  };
}

export function countUnread(userId: number): Promise<number> {
  return Notification.count({ where: { userId, readAt: null } });
}

export async function markRead(userId: number, notificationId: string): Promise<boolean> {
  const [updated] = await Notification.update(
    { readAt: new Date() },
    { where: { id: notificationId, userId, readAt: null } },
  );
  if (updated > 0) return true;
  return (await Notification.count({ where: { id: notificationId, userId } })) > 0;
}

export async function markAllRead(userId: number): Promise<number> {
  const [updated] = await Notification.update(
    { readAt: new Date() },
    { where: { userId, readAt: { [Op.is]: null } } },
  );
  return updated;
}

const KEEP_READ_FOR_DAYS = 90;

/** Removes notifications that were read more than 90 days ago. Unread ones are always kept. */
export function purgeOldNotifications(): Promise<number> {
  const cutoff = new Date(Date.now() - KEEP_READ_FOR_DAYS * 24 * 60 * 60 * 1000);
  return Notification.destroy({ where: { readAt: { [Op.lt]: cutoff } } });
}
