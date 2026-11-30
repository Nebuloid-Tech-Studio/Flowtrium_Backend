import { Op } from 'sequelize';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { Project } from '../models/project.model';
import { ProjectMilestone } from '../models/project-milestone.model';
import { OrganizationSetting } from '../models/organization.model';
import { OrganizationHoliday } from '../models/organization-holiday.model';
import { Role } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { onlyOpenSubtasks, subtaskScope } from './task-visibility';

const taskAuthorization = new TaskAuthorizationService();

const MAX_RANGE_DAYS = 100;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type CalendarItemKind = 'TASK' | 'PROJECT' | 'MILESTONE' | 'HOLIDAY';

export interface CalendarItem {
  id: string;
  kind: CalendarItemKind;
  title: string;
  date: string;
  projectId: string;
  projectName: string;
  taskId: string | null;
  done: boolean;
  overdue: boolean;
}

/** Throws a readable error unless from/to are YYYY-MM-DD dates no more than 100 days apart. */
export function assertRange(from: unknown, to: unknown): { from: string; to: string } {
  if (typeof from !== 'string' || typeof to !== 'string' || !DATE.test(from) || !DATE.test(to)) {
    throw new Error('Invalid range: from and to must be dates (YYYY-MM-DD)');
  }
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (Number.isNaN(days) || days < 0 || days > MAX_RANGE_DAYS) {
    throw new Error(`Invalid range: to must be on or after from, and at most ${MAX_RANGE_DAYS} days later`);
  }
  return { from, to };
}

async function todayFor(organizationId: string): Promise<string> {
  const organization = await OrganizationSetting.findByPk(organizationId, { attributes: ['timezone'] });
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: organization?.timezone || 'Asia/Kolkata' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Task deadlines, project deadlines and milestones between two dates, limited to what the
 * person can see: everything for the Owner; otherwise their own projects plus tasks assigned to them.
 */
export async function getCalendarItems(
  userRole: Role,
  userId: number,
  organizationId: string,
  from: string,
  to: string,
): Promise<CalendarItem[]> {
  const projectIds = await taskAuthorization.resolveGlobalAccess(userRole, userId, organizationId);
  const today = await todayFor(organizationId);
  const visibleProject = projectIds === null ? {} : { id: { [Op.in]: projectIds } };

  const taskWhere: Record<string | symbol, unknown> = {
    organizationId,
    deadline: { [Op.between]: [from, to] },
  };
  if (projectIds !== null) {
    taskWhere[Op.or] = [{ projectId: { [Op.in]: projectIds } }, { assigneeId: userId }];
  }

  const [tasks, projects, milestones, holidays] = await Promise.all([
    Task.findAll({
      where: onlyOpenSubtasks(taskWhere, await subtaskScope(userRole, userId, organizationId)),
      attributes: ['id', 'title', 'deadline', 'projectId'],
      include: [
        { model: TaskStatus, as: 'taskStatus', attributes: ['isCompleted'] },
        { model: Project, as: 'project', attributes: ['id', 'name'], required: true, where: { archivedAt: null } },
      ],
    }),
    Project.findAll({
      where: {
        organizationId,
        archivedAt: null,
        ...visibleProject,
        [Op.or]: [{ deadline: { [Op.between]: [from, to] } }, { endDate: { [Op.between]: [from, to] } }],
      },
      attributes: ['id', 'name', 'deadline', 'endDate', 'status'],
    }),
    ProjectMilestone.findAll({
      where: { organizationId, dueDate: { [Op.between]: [from, to] } },
      include: [{ model: Project, attributes: ['id', 'name'], required: true, where: { archivedAt: null, ...visibleProject } }],
    }),
    // The organization's holidays are for everyone.
    OrganizationHoliday.findAll({
      where: { organizationId, holidayDate: { [Op.between]: [from, to] } },
      attributes: ['id', 'name', 'holidayDate'],
    }),
  ]);

  const items: CalendarItem[] = [];
  for (const row of tasks) {
    const t = row.toJSON() as any;
    const date = String(t.deadline).slice(0, 10);
    const done = t.taskStatus?.isCompleted === true;
    items.push({
      id: `task-${t.id}`,
      kind: 'TASK',
      title: t.title,
      date,
      projectId: t.projectId,
      projectName: t.project?.name ?? '',
      taskId: t.id,
      done,
      overdue: !done && date < today,
    });
  }
  for (const p of projects) {
    const date = String(p.deadline ?? p.endDate).slice(0, 10);
    if (date < from || date > to) continue;
    const done = p.status === 'COMPLETED';
    items.push({
      id: `project-${p.id}`,
      kind: 'PROJECT',
      title: `${p.name} deadline`,
      date,
      projectId: p.id,
      projectName: p.name,
      taskId: null,
      done,
      overdue: !done && date < today,
    });
  }
  for (const m of milestones) {
    const json = m.toJSON() as any;
    const date = String(json.dueDate).slice(0, 10);
    const done = json.completedAt !== null;
    items.push({
      id: `milestone-${json.id}`,
      kind: 'MILESTONE',
      title: json.title,
      date,
      projectId: json.projectId,
      projectName: json.project?.name ?? '',
      taskId: null,
      done,
      overdue: !done && date < today,
    });
  }
  for (const h of holidays) {
    items.push({
      id: `holiday-${h.id}`,
      kind: 'HOLIDAY',
      title: h.name,
      date: String(h.holidayDate).slice(0, 10),
      projectId: '',
      projectName: '',
      taskId: null,
      done: false,
      overdue: false,
    });
  }
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
}
