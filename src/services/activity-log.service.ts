import { Op } from 'sequelize';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import { User } from '../models/user.model';
import { Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';

const taskAuthorization = new TaskAuthorizationService();

export interface ActivityLogQuery {
  page?: number;
  limit?: number;
  search?: string;
}

export async function listActivityLogs(
  userRole: Role,
  userId: number,
  organizationId: string,
  query: ActivityLogQuery,
) {
  const page = Math.max(1, query.page || 1);
  const limit = Math.min(100, Math.max(1, query.limit || 20));

  // Same visibility as the task list: everything for the Owner, otherwise the person's
  // own projects plus tasks assigned to them.
  const projectIds = await taskAuthorization.resolveGlobalAccess(userRole, userId, organizationId);
  const taskWhere: Record<string | symbol, unknown> = { organizationId };
  if (projectIds !== null) {
    taskWhere[Op.or] = [{ projectId: { [Op.in]: projectIds } }, { assigneeId: userId }];
  }
  const search = query.search?.trim();
  if (search) {
    taskWhere.title = { [Op.iLike]: `%${search}%` };
  }

  const { rows, count } = await TaskActivityLog.findAndCountAll({
    where: { organizationId },
    include: [
      {
        model: Task,
        attributes: ['id', 'title'],
        required: true,
        where: taskWhere,
        include: [{ model: Project, attributes: ['id', 'name'], required: true }],
      },
      { model: User, attributes: ['id', 'name'] },
    ],
    order: [['createdAt', 'DESC']],
    limit,
    offset: (page - 1) * limit,
    distinct: true,
  });

  return {
    logs: rows.map((row) => {
      const log = row.toJSON() as any;
      return {
        id: log.id,
        action: log.action,
        details: log.details,
        createdAt: log.createdAt,
        user: log.user ? { id: log.user.id, name: log.user.name } : null,
        task: { id: log.task.id, title: log.task.title },
        project: log.task.project ? { id: log.task.project.id, name: log.task.project.name } : null,
      };
    }),
    pagination: { page, limit, total: count, totalPages: Math.ceil(count / limit) },
  };
}
