/**
 * One answer to "may this person be told about this?", used both when a notification is sent and each time it is read.
 * It applies the person's effective permissions, not only their role. Make one checker per request: it remembers what it
 * has looked up.
 */
import { Task } from '../models/task.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { AccessLevel } from '../types';
import { getEffectivePermissions, getPermissionOverrides } from './effective-permissions.service';
import { isProjectParticipant, mayOpenProject, reviewerIds, taskViewerIds } from './notification-audience';
import type { NoticeAccess } from './notification-redaction';

export interface NoticeResource {
  type: string;
  taskId: string | null;
  projectId: string | null;
}

export interface Person {
  userId: number;
  /** The role as signed in ("OWNER", "MANAGER", ...). Looked up when not given. */
  role?: string;
}

const CLOSED: NoticeAccess = { readable: false, linksProject: false };

export function accessChecker(organizationId: string) {
  const memo = new Map<string, Promise<unknown>>();
  function once<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!memo.has(key)) memo.set(key, load());
    return memo.get(key) as Promise<T>;
  }

  const permissions = (userId: number) =>
    once(`permissions:${userId}`, () => getEffectivePermissions(userId, organizationId));
  const overrides = (userId: number) =>
    once(`overrides:${userId}`, () => getPermissionOverrides(userId, organizationId));
  const viewers = (taskId: string) => once(`viewers:${taskId}`, () => taskViewerIds(organizationId, taskId));
  const roleOf = (person: Person) =>
    person.role
      ? Promise.resolve(person.role)
      : once(`role:${person.userId}`, async () => {
          const user = await User.findOne({
            where: { id: person.userId, organizationId },
            attributes: ['id'],
            include: [{ model: Role, attributes: ['name'] }],
          });
          return (user?.role?.name ?? '').toUpperCase();
        });

  async function holds(userId: number, key: string): Promise<boolean> {
    return ((await permissions(userId)).get(key) ?? AccessLevel.NONE) !== AccessLevel.NONE;
  }

  async function opensTask(userId: number, taskId: string): Promise<boolean> {
    return (await viewers(taskId)).has(userId) && (await holds(userId, 'VIEW_TASKS'));
  }

  return {
    async check(person: Person, resource: NoticeResource): Promise<NoticeAccess> {
      const { userId } = person;
      // A file notice names a file, so it needs permission to view files as well as access to where the file is.
      const aboutAFile = resource.type === 'FILE_SHARED';
      if (aboutAFile && !(await holds(userId, 'VIEW_FILES'))) return CLOSED;

      if (resource.taskId) {
        const open = await opensTask(userId, resource.taskId);
        return { readable: open, linksProject: open };
      }
      if (resource.projectId) {
        // Viewing projects is decided per project; an explicit removal of the permission still counts.
        if ((await overrides(userId)).get('VIEW_PROJECTS') === AccessLevel.NONE) return CLOSED;
        const opens = await mayOpenProject(organizationId, resource.projectId, {
          userId,
          role: await roleOf(person),
        });
        // A project file is visible only to those who may open the project: taking part in it is not enough.
        const readable =
          opens || (!aboutAFile && (await isProjectParticipant(organizationId, resource.projectId, userId)));
        return { readable, linksProject: opens };
      }
      return { readable: true, linksProject: false };
    },

    /**
     * Whether to link someone to a design's review page: they need the Approvals page, no restriction on deciding, and
     * to be someone whose approval this task can take.
     */
    async mayReviewDesigns(userId: number, taskId: string): Promise<boolean> {
      if (!(await opensTask(userId, taskId)) || !(await holds(userId, 'VIEW_APPROVALS'))) return false;
      const deciding = (await overrides(userId)).get('EDIT_APPROVALS');
      if (deciding === AccessLevel.NONE || deciding === AccessLevel.VIEW) return false;
      const task = await Task.findOne({
        where: { id: taskId, organizationId },
        attributes: ['id', 'projectId', 'assigneeId', 'assignedBy'],
      });
      return !!task && (await reviewerIds(organizationId, task)).includes(userId);
    },
  };
}
