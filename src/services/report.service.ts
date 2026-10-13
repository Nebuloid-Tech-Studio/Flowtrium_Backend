import { Op } from 'sequelize';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { Project } from '../models/project.model';
import { User } from '../models/user.model';
import { OrganizationSetting } from '../models/organization.model';
import { Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';

const taskAuthorization = new TaskAuthorizationService();

interface Count {
  label: string;
  count: number;
  color?: string;
}

function tally(map: Map<string, Count>, key: string, label: string, color?: string): void {
  const entry = map.get(key) ?? { label, count: 0, color };
  entry.count++;
  map.set(key, entry);
}

export async function getTaskReport(userRole: Role, userId: number, organizationId: string) {
  // Same visibility as the task list: everything for the Owner, otherwise the person's
  // own projects plus tasks assigned to them.
  const projectIds = await taskAuthorization.resolveGlobalAccess(userRole, userId, organizationId);
  const where: Record<string | symbol, unknown> = { organizationId, parentTaskId: null };
  if (projectIds !== null) {
    where[Op.or] = [{ projectId: { [Op.in]: projectIds } }, { assigneeId: userId }];
  }

  const rows = await Task.findAll({
    where,
    attributes: ['id', 'title', 'priority', 'deadline', 'projectId', 'assigneeId'],
    include: [
      { model: TaskStatus, as: 'taskStatus', attributes: ['name', 'color', 'isCompleted'] },
      { model: Project, as: 'project', attributes: ['id', 'name'], required: true },
      { model: User, as: 'assignee', attributes: ['id', 'name'] },
    ],
  });

  const organization = await OrganizationSetting.findByPk(organizationId, { attributes: ['timezone'] });
  // "Today" as the organization sees it, not as the server's clock (UTC) does.
  // The en-CA locale writes dates as YYYY-MM-DD, the same shape as a deadline.
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: organization?.timezone || 'Asia/Kolkata',
  }).format(new Date());
  const byStatus = new Map<string, Count>();
  const byPriority = new Map<string, Count>();
  const byProject = new Map<string, { id: string; name: string; total: number; completed: number }>();
  const byPerson = new Map<string, { name: string; total: number; completed: number; overdue: number }>();
  const overdue: { id: string; title: string; deadline: string; project: string; assignee: string }[] = [];
  let completed = 0;

  for (const row of rows) {
    const task = row.toJSON() as any;
    const done = task.taskStatus?.isCompleted === true;
    const deadline = task.deadline ? String(task.deadline).slice(0, 10) : null;
    const late = !done && !!deadline && deadline < today;
    const projectName = task.project?.name ?? 'No project';
    const personName = task.assignee?.name ?? 'Unassigned';
    if (done) completed++;

    tally(byStatus, task.taskStatus?.name ?? 'No status', task.taskStatus?.name ?? 'No status', task.taskStatus?.color);
    tally(byPriority, task.priority, task.priority);

    const project = byProject.get(task.projectId) ?? { id: task.projectId, name: projectName, total: 0, completed: 0 };
    project.total++;
    if (done) project.completed++;
    byProject.set(task.projectId, project);

    const personKey = String(task.assigneeId ?? 'none');
    const person = byPerson.get(personKey) ?? { name: personName, total: 0, completed: 0, overdue: 0 };
    person.total++;
    if (done) person.completed++;
    if (late) person.overdue++;
    byPerson.set(personKey, person);

    if (late) {
      overdue.push({ id: task.id, title: task.title, deadline: deadline as string, project: projectName, assignee: personName });
    }
  }

  const priorityOrder = ['URGENT', 'HIGH', 'MEDIUM', 'LOW'];
  return {
    totals: {
      tasks: rows.length,
      completed,
      open: rows.length - completed,
      overdue: overdue.length,
      completionRate: rows.length ? Math.round((completed / rows.length) * 100) : 0,
    },
    byStatus: [...byStatus.values()].sort((a, b) => b.count - a.count),
    byPriority: [...byPriority.values()].sort(
      (a, b) => priorityOrder.indexOf(a.label) - priorityOrder.indexOf(b.label),
    ),
    byProject: [...byProject.values()].sort((a, b) => b.total - a.total),
    byPerson: [...byPerson.values()].sort((a, b) => b.total - a.total),
    overdue: overdue.sort((a, b) => a.deadline.localeCompare(b.deadline)).slice(0, 20),
  };
}
