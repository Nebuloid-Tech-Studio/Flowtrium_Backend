import { Op } from 'sequelize';
import { Department } from '../models/department.model';
import { User } from '../models/user.model';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { Project } from '../models/project.model';
import { UserCapacity } from '../models/user-capacity.model';
import { OrganizationSetting } from '../models/organization.model';

export const DEFAULT_WEEKLY_HOURS = 40;
export const MAX_WEEKLY_HOURS = 80;

function dateIn(timezone: string, offsetDays = 0): string {
  const at = new Date(Date.now() + offsetDays * 86_400_000);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/**
 * A team's workload: for each member, the open tasks assigned to them and the estimated hours
 * due in the next 7 days (overdue work included), against their weekly hours.
 */
export async function getTeamCapacity(organizationId: string, departmentId: number) {
  const department = await Department.findOne({
    where: { id: departmentId, organizationId },
    include: [{ model: User, as: 'headOfDepartment', attributes: ['id', 'name'] }],
  });
  if (!department) throw new Error('Department not found');

  const members = await User.findAll({
    where: { organizationId, departmentId, status: 'ACTIVE' },
    attributes: ['id', 'name', 'designation'],
    order: [['name', 'ASC']],
  });
  const ids = members.map((m) => m.id);

  const organization = await OrganizationSetting.findByPk(organizationId, { attributes: ['timezone'] });
  const timezone = organization?.timezone || 'Asia/Kolkata';
  const today = dateIn(timezone);
  const weekEnd = dateIn(timezone, 6);

  const [capacities, tasks] = await Promise.all([
    ids.length ? UserCapacity.findAll({ where: { userId: ids, organizationId } }) : [],
    ids.length
      ? Task.findAll({
          where: { organizationId, assigneeId: { [Op.in]: ids } },
          attributes: ['id', 'assigneeId', 'deadline', 'estimatedHours'],
          include: [
            { model: TaskStatus, as: 'taskStatus', attributes: [], where: { isCompleted: false } },
            { model: Project, as: 'project', attributes: [], required: true, where: { archivedAt: null } },
          ],
        })
      : [],
  ]);
  const hoursOf = new Map(capacities.map((c) => [c.userId, c.weeklyHours]));

  const rows = members.map((member) => {
    const mine = tasks.filter((t) => t.assigneeId === member.id);
    const dueSoon = mine.filter((t) => t.deadline && String(t.deadline).slice(0, 10) <= weekEnd);
    const overdue = mine.filter((t) => t.deadline && String(t.deadline).slice(0, 10) < today).length;
    const sum = (list: Task[]) => list.reduce((total, t) => total + Number(t.estimatedHours ?? 0), 0);
    const weeklyHours = hoursOf.get(member.id) ?? DEFAULT_WEEKLY_HOURS;
    const dueSoonHours = Math.round(sum(dueSoon) * 10) / 10;
    return {
      userId: member.id,
      name: member.name,
      designation: member.designation,
      isLead: department.headOfDepartmentId === member.id,
      weeklyHours,
      openTasks: mine.length,
      openHours: Math.round(sum(mine) * 10) / 10,
      dueSoonTasks: dueSoon.length,
      dueSoonHours,
      unestimatedTasks: mine.filter((t) => t.estimatedHours === null).length,
      overdueTasks: overdue,
      loadPercent: weeklyHours > 0 ? Math.round((dueSoonHours / weeklyHours) * 100) : 0,
    };
  });

  const totalHours = rows.reduce((total, r) => total + r.weeklyHours, 0);
  const totalDueSoon = rows.reduce((total, r) => total + r.dueSoonHours, 0);
  const lead = (department.toJSON() as any).headOfDepartment;
  return {
    department: { id: department.id, name: department.name, lead: lead ? { id: lead.id, name: lead.name } : null },
    window: { from: today, to: weekEnd },
    totals: {
      members: rows.length,
      weeklyHours: totalHours,
      dueSoonHours: Math.round(totalDueSoon * 10) / 10,
      loadPercent: totalHours > 0 ? Math.round((totalDueSoon / totalHours) * 100) : 0,
    },
    members: rows,
  };
}

export async function setWeeklyHours(organizationId: string, actorId: number, userId: number, weeklyHours: number) {
  if (!Number.isInteger(weeklyHours) || weeklyHours < 0 || weeklyHours > MAX_WEEKLY_HOURS) {
    throw new Error(`Weekly hours must be a whole number from 0 to ${MAX_WEEKLY_HOURS}`);
  }
  const user = await User.findOne({ where: { id: userId, organizationId }, attributes: ['id'] });
  if (!user) throw new Error('User not found');
  await UserCapacity.upsert({ userId, organizationId, weeklyHours, updatedBy: actorId });
  return { userId, weeklyHours };
}
