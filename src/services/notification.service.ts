import { Op } from 'sequelize';
import { Notification } from '../models/notification.model';
import { User } from '../models/user.model';
import { UserPreference } from '../models/user-preference.model';
import { Task } from '../models/task.model';
import sequelize from '../config/database';
import { activeInOrganization, mayOpenProject, taskViewerIds } from './notification-audience';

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
  | 'FILE_SHARED'
  | 'TASK_UPDATED'
  | 'DESIGN_COMMENT';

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
  'TASK_UPDATED',
  'DESIGN_COMMENT',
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


/** An identical notification the person has not read yet is not repeated within this window. */
export const DUPLICATE_WINDOW_MS = 60 * 1000;

/**
 * Stores each row unless the same person already has the same unread one from the last minute: a double click, a retried
 * request, or two events that say the same thing. An advisory lock per person and message makes two requests arriving
 * together take turns, so the second one sees the first. Rows are locked in user order, so two calls cannot deadlock.
 */
async function insertOnce(rows: Array<Record<string, any>>): Promise<void> {
  const since = new Date(Date.now() - DUPLICATE_WINDOW_MS);
  await sequelize.transaction(async (transaction) => {
    for (const row of rows) {
      const same = {
        organizationId: row.organizationId,
        userId: row.userId,
        actorId: row.actorId,
        type: row.type,
        taskId: row.taskId,
        projectId: row.projectId,
        title: row.title,
        message: row.message,
      };
      await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
        replacements: { key: `notification:${Object.values(same).join('|')}` },
        transaction,
      });
      const repeated = await Notification.count({
        where: { ...same, readAt: null, createdAt: { [Op.gte]: since } },
        transaction,
      });
      if (repeated === 0) await Notification.create(row, { transaction });
    }
  });
}

/**
 * The one way a notification is created (reminders aside). Call it only after the change it describes is committed.
 * Whatever the caller asks for, it reaches only active people of the organization, never the person who acted, and
 * nobody who muted the type. A notification about a task reaches only people who may open that task.
 */
export async function notify(input: NotifyInput): Promise<void> {
  try {
    const candidates = [...new Set(input.recipients)].filter(
      (id): id is number => typeof id === 'number' && id !== input.actorId,
    );
    if (candidates.length === 0) return;
    let allowed = await activeInOrganization(input.organizationId, candidates);
    if (input.taskId && allowed.length > 0) {
      const viewers = await taskViewerIds(input.organizationId, input.taskId);
      allowed = allowed.filter((id) => viewers.has(id));
    }
    const muted = await mutedRecipients(allowed, input.type);
    const recipients = allowed.filter((id) => !muted.has(id)).sort((a, b) => a - b);
    if (recipients.length === 0) return;

    await insertOnce(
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

/** Who is reading the list. With it, what they can no longer open is not linked. */
export interface NotificationViewer {
  organizationId: string;
  role: string;
}

/**
 * Which of these notifications point at something the person may open now. A deleted or newly restricted task or project
 * keeps its entry and title, but loses its link and message.
 */
async function openableRows(
  userId: number,
  viewer: NotificationViewer,
  rows: Array<{ id: string; taskId: string | null; projectId: string | null }>,
): Promise<Set<string>> {
  const tasks = new Map<string, Promise<boolean>>();
  const projects = new Map<string, Promise<boolean>>();
  const results = await Promise.all(
    rows.map(async (row) => {
      if (row.taskId) {
        if (!tasks.has(row.taskId)) {
          tasks.set(row.taskId, taskViewerIds(viewer.organizationId, row.taskId).then((ids) => ids.has(userId)));
        }
        return { id: row.id, open: await tasks.get(row.taskId)! };
      }
      if (row.projectId) {
        if (!projects.has(row.projectId)) {
          projects.set(
            row.projectId,
            mayOpenProject(viewer.organizationId, row.projectId, { userId, role: viewer.role }),
          );
        }
        return { id: row.id, open: await projects.get(row.projectId)! };
      }
      return { id: row.id, open: true };
    }),
  );
  return new Set(results.filter((r) => r.open).map((r) => r.id));
}

export async function listNotifications(
  userId: number,
  page = 1,
  limit = 20,
  unreadOnly = false,
  viewer?: NotificationViewer,
) {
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

  const openable = viewer ? await openableRows(userId, viewer, rows) : null;
  // Design notifications also open the design's review page. Loaded only when there is one to resolve.
  const designRows = rows.filter(
    (n) => (n.type === 'DESIGN_DECISION' || n.type === 'DESIGN_COMMENT') && (!openable || openable.has(n.id)),
  );
  const deliverableOf =
    viewer && designRows.length > 0
      ? await (await import('./notification-design-link')).designsFor(viewer.organizationId, designRows)
      : new Map<string, string>();

  return {
    notifications: rows.map((n) => {
      const available = !openable || openable.has(n.id);
      return {
        id: n.id,
        type: n.type,
        title: n.title,
        message: available ? n.message : null,
        taskId: available ? n.taskId : null,
        parentTaskId: available && n.taskId ? parentOf.get(n.taskId) ?? null : null,
        projectId: available ? n.projectId : null,
        deliverableId: deliverableOf.get(n.id) ?? null,
        available,
        actorName: n.actorId ? actorName.get(n.actorId) ?? null : null,
        read: n.readAt !== null,
        createdAt: n.createdAt,
      };
    }),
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
