import { Op } from 'sequelize';
import { Project } from '../models/project.model';
import { Task } from '../models/task.model';
import { TaskAttachment } from '../models/task-attachment.model';
import { User } from '../models/user.model';
import { Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { onlyOpenSubtasks, subtaskScope } from './task-visibility';

const taskAuthorization = new TaskAuthorizationService();

/** Escapes LIKE wildcards so a search for "50%" means the text "50%". */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Searches what the person can see: projects, tasks and task files by the same rules as the
 * task list, and active people in the organization (everyone can see who their colleagues are).
 */
export async function globalSearch(
  userRole: Role,
  userId: number,
  organizationId: string,
  query: string,
  options: { includeProjects: boolean } = { includeProjects: true },
) {
  const text = query.trim().slice(0, 100);
  if (text.length < 2) return { projects: [], tasks: [], people: [], files: [] };
  const like = { [Op.iLike]: likePattern(text) };

  const projectIds = await taskAuthorization.resolveGlobalAccess(userRole, userId, organizationId);
  const visibleProject = projectIds === null ? {} : { id: { [Op.in]: projectIds } };
  const taskScope: Record<string | symbol, unknown> = { organizationId };
  if (projectIds !== null) {
    taskScope[Op.or] = [{ projectId: { [Op.in]: projectIds } }, { assigneeId: userId }];
  }

  // Project access alone does not open other people's subtasks.
  const subtasks = await subtaskScope(userRole, userId, organizationId);

  const [projects, tasks, people, files] = await Promise.all([
    options.includeProjects
      ? Project.findAll({
          where: { organizationId, ...visibleProject, [Op.or]: [{ name: like }, { projectCode: like }] },
          attributes: ['id', 'name', 'projectCode', 'status'],
          order: [['updatedAt', 'DESC']],
          limit: 5,
        })
      : Promise.resolve([] as Project[]),
    Task.findAll({
      where: onlyOpenSubtasks({ ...taskScope, title: like }, subtasks),
      attributes: ['id', 'title', 'projectId'],
      include: [{ model: Project, as: 'project', attributes: ['name'], required: true }],
      order: [['updatedAt', 'DESC']],
      limit: 8,
    }),
    User.findAll({
      where: { organizationId, status: 'ACTIVE', [Op.or]: [{ name: like }, { email: like }] },
      attributes: ['id', 'name', 'designation'],
      order: [['name', 'ASC']],
      limit: 5,
    }),
    TaskAttachment.findAll({
      where: { organizationId, originalName: like },
      attributes: ['id', 'originalName', 'taskId'],
      include: [
        {
          model: Task,
          attributes: ['id', 'title'],
          required: true,
          where: onlyOpenSubtasks(taskScope, subtasks),
          include: [{ model: Project, as: 'project', attributes: ['name'], required: true }],
        },
      ],
      order: [['createdAt', 'DESC']],
      limit: 5,
    }),
  ]);

  return {
    projects: projects.map((p) => ({ id: p.id, name: p.name, code: p.projectCode, status: p.status })),
    tasks: tasks.map((t) => {
      const json = t.toJSON() as any;
      return { id: json.id, title: json.title, projectId: json.projectId, projectName: json.project?.name ?? '' };
    }),
    people: people.map((u) => ({ id: u.id, name: u.name, designation: u.designation, self: u.id === userId })),
    files: files.map((f) => {
      const json = f.toJSON() as any;
      return { id: json.id, name: json.originalName, taskId: json.taskId, taskTitle: json.task?.title ?? '' };
    }),
  };
}
