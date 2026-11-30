import { Op } from 'sequelize';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { ActivityEvent } from '../models/activity-event.model';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import { User } from '../models/user.model';
import { Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import {
  hiddenDeletionEventIds,
  hiddenHistoryIds,
  onlyOpenSubtasks,
  subtaskScope,
} from './task-visibility';

const taskAuthorization = new TaskAuthorizationService();

export type ActivityKind = 'ALL' | 'TASKS' | 'PROJECTS' | 'SIGN_INS';

export interface ActivityLogQuery {
  page?: number;
  limit?: number;
  search?: string;
  projectId?: string;
  kind?: ActivityKind;
}

interface ActivityRow {
  id: string;
  source: 'TASK' | 'EVENT';
  action: string;
  details: unknown;
  subject: string | null;
  createdAt: Date;
  user: { id: number; name: string } | null;
  task: { id: string; title: string } | null;
  project: { id: string; name: string } | null;
}

function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Task activity and organization activity (sign-ins, project changes, members, milestones) in one
 * list, newest first. The Owner sees everything; others see their own projects, tasks assigned
 * to them, and their own sign-ins.
 */
export async function listActivityLogs(
  userRole: Role,
  userId: number,
  organizationId: string,
  query: ActivityLogQuery,
) {
  const page = Math.max(1, query.page || 1);
  const limit = Math.min(100, Math.max(1, query.limit || 20));
  const kind: ActivityKind = query.kind ?? 'ALL';
  // Both sources are read up to the end of the requested page, then merged.
  const window = page * limit;
  const search = query.search?.trim();

  const projectIds = await taskAuthorization.resolveGlobalAccess(userRole, userId, organizationId);

  let taskRows: ActivityRow[] = [];
  let taskTotal = 0;
  if (kind === 'ALL' || kind === 'TASKS') {
    const taskWhere: Record<string | symbol, unknown> = { organizationId };
    if (projectIds !== null) {
      taskWhere[Op.or] = [{ projectId: { [Op.in]: projectIds } }, { assigneeId: userId }];
    }
    if (query.projectId) taskWhere.projectId = query.projectId;
    if (search) taskWhere.title = { [Op.iLike]: likePattern(search) };

    const subtasks = await subtaskScope(userRole, userId, organizationId);
    // A parent's history names its subtasks, so those entries are checked too.
    const hidden = await hiddenHistoryIds(organizationId, subtasks);

    const { rows, count } = await TaskActivityLog.findAndCountAll({
      where: { organizationId, ...(hidden.length > 0 ? { id: { [Op.notIn]: hidden } } : {}) },
      include: [
        {
          model: Task,
          attributes: ['id', 'title'],
          required: true,
          where: onlyOpenSubtasks(taskWhere, subtasks),
          include: [{ model: Project, attributes: ['id', 'name'], required: true }],
        },
        { model: User, attributes: ['id', 'name'] },
      ],
      order: [['createdAt', 'DESC']],
      limit: window,
      distinct: true,
    });
    taskTotal = count;
    taskRows = rows.map((row) => {
      const log = row.toJSON() as any;
      return {
        id: log.id,
        source: 'TASK',
        action: log.action,
        details: log.details,
        subject: log.task.title,
        createdAt: log.createdAt,
        user: log.user ? { id: log.user.id, name: log.user.name } : null,
        task: { id: log.task.id, title: log.task.title },
        project: log.task.project ? { id: log.task.project.id, name: log.task.project.name } : null,
      };
    });
  }

  let eventRows: ActivityRow[] = [];
  let eventTotal = 0;
  if (kind !== 'TASKS') {
    const where: Record<string | symbol, unknown> = { organizationId };
    const and: unknown[] = [];
    if (kind === 'SIGN_INS') where.action = 'SIGNED_IN';
    if (kind === 'PROJECTS') where.action = { [Op.ne]: 'SIGNED_IN' };
    if (query.projectId) where.projectId = query.projectId;
    if (projectIds !== null) {
      and.push({ [Op.or]: [{ projectId: { [Op.in]: projectIds } }, { userId }] });
    }
    if (search) and.push({ subject: { [Op.iLike]: likePattern(search) } });
    const hiddenEvents = await hiddenDeletionEventIds(
      organizationId,
      await subtaskScope(userRole, userId, organizationId),
    );
    if (hiddenEvents.length > 0) and.push({ id: { [Op.notIn]: hiddenEvents } });
    if (and.length) where[Op.and] = and;

    const { rows, count } = await ActivityEvent.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit: window,
    });
    eventTotal = count;

    const userIds = [...new Set(rows.map((r) => r.userId).filter((id): id is number => id !== null))];
    const projIds = [...new Set(rows.map((r) => r.projectId).filter((id): id is string => id !== null))];
    const [users, projects] = await Promise.all([
      userIds.length ? User.findAll({ where: { id: userIds }, attributes: ['id', 'name'] }) : [],
      projIds.length ? Project.findAll({ where: { id: projIds }, attributes: ['id', 'name'], paranoid: false }) : [],
    ]);
    const userName = new Map(users.map((u) => [u.id, u.name]));
    const projectName = new Map(projects.map((p) => [p.id, p.name]));

    eventRows = rows.map((e) => ({
      id: e.id,
      source: 'EVENT',
      action: e.action,
      details: e.details,
      subject: e.subject,
      createdAt: e.createdAt,
      user: e.userId ? { id: e.userId, name: userName.get(e.userId) ?? 'Unknown' } : null,
      task: null,
      project: e.projectId ? { id: e.projectId, name: projectName.get(e.projectId) ?? e.subject ?? 'Project' } : null,
    }));
  }

  const merged = [...taskRows, ...eventRows]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice((page - 1) * limit, window);
  const total = taskTotal + eventTotal;

  return {
    logs: merged,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}
