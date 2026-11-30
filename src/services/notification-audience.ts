/**
 * Who may open a task or project, for notifications. It mirrors the rules the pages are opened with (canViewTask and
 * canViewProject), so a notification is never sent to, or opens something for, a person those rules would refuse.
 * It imports only models, so the notification services can use it without an import cycle.
 */
import { Op } from 'sequelize';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { TaskMember } from '../models/task-member.model';
import { ProjectCoManager } from '../models/project-co-manager.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';

const isId = (value: unknown): value is number => typeof value === 'number';
const MANAGING_ROLES = new Set(['OWNER', 'MANAGER']);

/** The organization's active Owners (and Admins, who have the same access). */
export async function organizationOwnerIds(organizationId: string): Promise<number[]> {
  const owners = await User.findAll({
    where: { organizationId, status: 'ACTIVE' },
    attributes: ['id'],
    include: [{ model: Role, attributes: [], where: { name: { [Op.in]: ['Owner', 'Admin'] }, isSystem: true } }],
  });
  return owners.map((u) => u.id);
}

/** Of these people, the active ones who belong to this organization. */
export async function activeInOrganization(organizationId: string, userIds: number[]): Promise<number[]> {
  if (userIds.length === 0) return [];
  const users = await User.findAll({
    where: { id: userIds, organizationId, status: 'ACTIVE' },
    attributes: ['id'],
  });
  const active = new Set(users.map((u) => u.id));
  return userIds.filter((id) => active.has(id));
}

interface TaskFacts {
  id: string;
  projectId: string;
  parentTaskId: string | null;
  assigneeId: number | null;
  assignedBy: number | null;
  createdBy: number | null;
}

async function projectPeople(organizationId: string, projectId: string) {
  const [project, members, coManagers] = await Promise.all([
    Project.findOne({ where: { id: projectId, organizationId }, attributes: ['id', 'managerId'] }),
    ProjectMember.findAll({ where: { projectId, organizationId }, attributes: ['userId', 'roleInProject'] }),
    ProjectCoManager.findAll({ where: { projectId, organizationId } }),
  ]);
  return { project, members, coManagers };
}

/** Everyone who may open this task or subtask. Empty when it does not exist in this organization. */
export async function taskViewerIds(organizationId: string, taskId: string): Promise<Set<number>> {
  const row = await Task.findOne({
    where: { id: taskId, organizationId },
    attributes: ['id', 'projectId', 'parentTaskId', 'assigneeId', 'assignedBy', 'createdBy'],
  });
  if (!row) return new Set();
  const task = row as unknown as TaskFacts;
  const [{ project, members, coManagers }, taskMembers, owners] = await Promise.all([
    projectPeople(organizationId, task.projectId),
    TaskMember.findAll({ where: { taskId }, attributes: ['userId'] }),
    organizationOwnerIds(organizationId),
  ]);
  if (!project) return new Set();
  // Every project member may open a task; a subtask is open only to those who run the project or take part in it.
  const memberViewers = task.parentTaskId
    ? members.filter((m) => MANAGING_ROLES.has(String(m.roleInProject ?? '').toUpperCase()))
    : members;
  return new Set(
    [
      ...owners,
      project.managerId,
      ...memberViewers.map((m) => m.userId),
      ...coManagers.map((c) => c.userId),
      ...taskMembers.map((m) => m.userId),
      task.assigneeId,
      task.assignedBy,
      // As canViewTask: the creator of a subtask nobody is assigned to may still open it.
      task.parentTaskId && task.assigneeId === null ? task.createdBy : null,
    ].filter(isId),
  );
}

/**
 * The people whose approval a submitted task or subtask can take, following canApproveStage: the Owner; whoever assigned
 * it; and, unless the Owner assigned it, the people who run the project and co-managers allowed to approve. The assignee
 * never reviews their own work.
 */
export async function reviewerIds(
  organizationId: string,
  task: { projectId: string; assigneeId: number | null; assignedBy: number | null },
  stage: 'manager' | 'owner' = 'manager',
): Promise<number[]> {
  const owners = await organizationOwnerIds(organizationId);
  const reviewers = new Set<number>(owners);
  if (stage === 'manager') {
    if (isId(task.assignedBy)) reviewers.add(task.assignedBy);
    if (!isId(task.assignedBy) || !owners.includes(task.assignedBy)) {
      const { project, members, coManagers } = await projectPeople(organizationId, task.projectId);
      if (isId(project?.managerId)) reviewers.add(project!.managerId);
      for (const m of members) {
        if (MANAGING_ROLES.has(String(m.roleInProject ?? '').toUpperCase())) reviewers.add(m.userId);
      }
      for (const c of coManagers) {
        if (c.canApproveWork) reviewers.add(c.userId);
      }
    }
  }
  if (isId(task.assigneeId) && !owners.includes(task.assigneeId)) reviewers.delete(task.assigneeId);
  return [...reviewers];
}

/** The people who work on a project: its manager, co-managers and members. */
export async function projectTeamIds(organizationId: string, projectId: string): Promise<number[]> {
  const { project, members, coManagers } = await projectPeople(organizationId, projectId);
  if (!project) return [];
  return [
    ...new Set(
      [project.managerId, ...members.map((m) => m.userId), ...coManagers.map((c) => c.userId)].filter(isId),
    ),
  ];
}

/** Whether this person takes part in the project: runs it, is a member of it, or holds a task in it. */
export async function isProjectParticipant(organizationId: string, projectId: string, userId: number): Promise<boolean> {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['id', 'managerId'],
  });
  if (!project) return false;
  if (project.managerId === userId) return true;
  const where = { organizationId, projectId, userId };
  if (await ProjectMember.findOne({ where, attributes: ['id'] })) return true;
  if (await ProjectCoManager.findOne({ where, attributes: ['id'] })) return true;
  return !!(await Task.findOne({
    where: { organizationId, projectId, assigneeId: userId },
    attributes: ['id'],
  }));
}

/**
 * Whether this person may open the project's page, as canViewProject decides: the Owner always; a Manager only a project
 * they manage or co-manage; anyone else where they are a member or hold a task.
 */
export async function mayOpenProject(
  organizationId: string,
  projectId: string,
  viewer: { userId: number; role: string },
): Promise<boolean> {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['id', 'managerId'],
  });
  if (!project) return false;
  if (viewer.role === 'OWNER') return true;
  const where = { organizationId, projectId, userId: viewer.userId };
  if (viewer.role === 'MANAGER') {
    return project.managerId === viewer.userId || !!(await ProjectCoManager.findOne({ where, attributes: ['id'] }));
  }
  if (await ProjectMember.findOne({ where, attributes: ['id'] })) return true;
  return !!(await Task.findOne({
    where: { organizationId, projectId, assigneeId: viewer.userId },
    attributes: ['id'],
  }));
}
