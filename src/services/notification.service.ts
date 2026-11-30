import { Op } from 'sequelize';
import { Notification } from '../models/notification.model';
import { User } from '../models/user.model';
import { UserPreference } from '../models/user-preference.model';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import sequelize from '../config/database';
import { activeInOrganization } from './notification-audience';
import { accessChecker } from './notification-access';
import { FullNotice, presentNotice } from './notification-redaction';
import {
  NOTIFICATION_TYPES,
  NotificationType,
  clipMessage,
  fallbackMessage,
  mayStoreParentName,
  messageWithoutParent,
} from './notification-messages';

export { NOTIFICATION_TYPES };
export type { NotificationType };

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
  /** Required: every notification says what happened. Wording comes from notification-messages. */
  message: string;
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
 * nobody who muted the type. One about a task, project or file reaches only people who may be told about it now, with
 * their effective permissions. One with no reference must use a wording from SAFE_NOTICES, or it is shown to nobody.
 */
export async function notify(input: NotifyInput): Promise<void> {
  try {
    const candidates = [...new Set(input.recipients)].filter(
      (id): id is number => typeof id === 'number' && id !== input.actorId,
    );
    if (candidates.length === 0) return;
    let allowed = await activeInOrganization(input.organizationId, candidates);
    if ((input.taskId || input.projectId) && allowed.length > 0) {
      const checker = accessChecker(input.organizationId);
      const resource = { type: input.type, taskId: input.taskId ?? null, projectId: input.projectId ?? null };
      const access = await Promise.all(allowed.map((userId) => checker.check({ userId }, resource)));
      allowed = allowed.filter((_, index) => access[index].readable);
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
        title: input.title.trim().slice(0, 255) || 'Notification',
        // The last resort, should a caller ever pass a blank one.
        message: clipMessage(input.message?.trim() || fallbackMessage(input.type)),
        taskId: input.taskId ?? null,
        projectId: input.projectId ?? null,
      })),
    );
  } catch (err) {
    console.error('Failed to save notification:', err);
  }
}

/** Who is reading the list: decides what each notification may still show them. */
export interface NotificationViewer {
  organizationId: string;
  role: string;
}

export async function listNotifications(
  userId: number,
  page = 1,
  limit = 20,
  unreadOnly = false,
  /** Required, so that no caller can list notifications without the access check. */
  viewer: NotificationViewer,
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
    ? await Task.findAll({
        where: { id: taskIds, parentTaskId: { [Op.ne]: null } },
        attributes: ['id', 'parentTaskId', 'title'],
      })
    : [];
  const parentOf = new Map(subtasks.map((t) => [t.id, t.parentTaskId]));
  const subtaskTitle = new Map(subtasks.map((t) => [t.id, t.title]));

  const checker = accessChecker(viewer.organizationId);
  const person = { userId, role: viewer.role };
  const access = await Promise.all(rows.map((n) => checker.check(person, n)));

  // A design notification also opens the design's review page, but only for someone allowed to review it.
  const reviewable = await Promise.all(
    rows.map(
      async (n, index) =>
        (n.type === 'DESIGN_DECISION' || n.type === 'DESIGN_COMMENT') &&
        !!n.taskId &&
        access[index].readable &&
        (await checker.mayReviewDesigns(userId, n.taskId)),
    ),
  );
  // Some kinds of subtask notification may name the parent, which not everyone who can open the subtask may open. If
  // access to the parent cannot be confirmed, the stored message is not used.
  const parentClosed = await Promise.all(
    rows.map(async (n, index) => {
      const parentId = n.taskId ? parentOf.get(n.taskId) : null;
      if (!parentId || !access[index].readable || !mayStoreParentName(n.type)) return false;
      return checker.check(person, { type: n.type, taskId: parentId, projectId: null }).then(
        (parent) => !parent.readable,
        () => true,
      );
    }),
  );
  const closedProjectIds = [
    ...new Set(rows.filter((n, index) => parentClosed[index] && n.projectId).map((n) => n.projectId as string)),
  ];
  const closedProjects = closedProjectIds.length
    ? await Project.findAll({
        where: { id: closedProjectIds, organizationId: viewer.organizationId },
        attributes: ['id', 'name'],
      })
    : [];
  const projectName = new Map(closedProjects.map((p) => [p.id, p.name]));
  const designRows = rows.filter((_, index) => reviewable[index]);
  const deliverableOf =
    designRows.length > 0
      ? await (await import('./notification-design-link')).designsFor(viewer.organizationId, designRows)
      : new Map<string, string>();

  return {
    notifications: rows.map((n, index) => {
      const full: FullNotice = {
        id: n.id,
        type: n.type,
        title: n.title,
        message: parentClosed[index]
          ? messageWithoutParent(n.type, {
              actor: n.actorId ? actorName.get(n.actorId) : null,
              subtask: subtaskTitle.get(n.taskId as string),
              project: n.projectId ? projectName.get(n.projectId) : null,
            })
          : n.message,
        taskId: n.taskId,
        parentTaskId: n.taskId ? parentOf.get(n.taskId) ?? null : null,
        projectId: n.projectId,
        deliverableId: deliverableOf.get(n.id) ?? null,
        actorName: n.actorId ? actorName.get(n.actorId) ?? null : null,
        read: n.readAt !== null,
        createdAt: n.createdAt,
      };
      return presentNotice(full, access[index]);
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
