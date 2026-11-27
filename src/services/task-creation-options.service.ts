/**
 * The projects offered when creating a task: open projects in which this person may create one. It asks the same rules
 * the create request is checked against, so the form never offers a project the server would refuse.
 */
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { ProjectCoManager } from '../models/project-co-manager.model';
import { AccessLevel, Role as RoleEnum } from '../types';
import { getEffectivePermissions, getPermissionOverrides } from './effective-permissions.service';
import { completedStatusIds, projectStateFrom } from './project-state';
import { TaskAccessContext, TaskAuthorizationService } from './task-authorization.service';

export type NoEligibleProjectReason =
  /** Their role or permissions do not include creating tasks. */
  | 'NOT_ALLOWED'
  /** There are no projects yet. */
  | 'NO_PROJECTS'
  /** There is no project they run or were given task creation in. */
  | 'NONE_ASSIGNED'
  /** Every project they could use is completed or archived. */
  | 'ALL_CLOSED';

export interface TaskCreationOptions {
  projects: Array<{ id: string; name: string }>;
  /** Set only when there is no project to offer. */
  emptyReason: NoEligibleProjectReason | null;
}

const taskAuthorization = new TaskAuthorizationService();

const none = (emptyReason: NoEligibleProjectReason): TaskCreationOptions => ({ projects: [], emptyReason });

/** The checks in front of the create route: View Tasks, and no override that takes Create Tasks away. */
async function routeAllowsCreation(userRole: RoleEnum, userId: number, organizationId: string): Promise<boolean> {
  if (userRole === RoleEnum.SUPER_ADMIN) return false;
  const view = (await getEffectivePermissions(userId, organizationId)).get('VIEW_TASKS') ?? AccessLevel.NONE;
  if (view === AccessLevel.NONE) return false;
  const create = (await getPermissionOverrides(userId, organizationId)).get('CREATE_TASKS');
  return create === undefined || create === AccessLevel.CREATE_UPDATE || create === AccessLevel.FULL;
}

export async function listTaskCreationProjects(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
): Promise<TaskCreationOptions> {
  if (userRole === RoleEnum.EMPLOYEE || !(await routeAllowsCreation(userRole, userId, organizationId))) {
    return none('NOT_ALLOWED');
  }

  const [projects, memberships, coManaged, completedIds] = await Promise.all([
    Project.findAll({
      where: { organizationId },
      attributes: ['id', 'name', 'managerId', 'status', 'statusId', 'archivedAt'],
      order: [['name', 'ASC']],
    }),
    ProjectMember.findAll({ where: { userId }, attributes: ['projectId', 'roleInProject'] }),
    ProjectCoManager.findAll({ where: { organizationId, userId } }),
    completedStatusIds(organizationId),
  ]);
  const memberRole = new Map(memberships.map((m) => [m.projectId, m.roleInProject]));
  const coManagerOf = new Map(coManaged.map((row) => [row.projectId, row]));

  const permitted = projects.filter((project) => {
    const role = memberRole.get(project.id);
    const ctx: TaskAccessContext = {
      userRole,
      userId,
      organizationId,
      project,
      task: null,
      projectRole: role ? taskAuthorization.normalizeRole(role) : null,
      isProjectMember: memberRole.has(project.id) || project.managerId === userId,
      isTaskMember: false,
      isAssignee: false,
      coManager: coManagerOf.get(project.id) ?? null,
    };
    return taskAuthorization.holdsTaskCreationRight(ctx);
  });

  const open = permitted.filter((project) => projectStateFrom(project, completedIds).lifecycle === 'ongoing');
  if (open.length > 0) {
    return { projects: open.map((p) => ({ id: p.id, name: p.name })), emptyReason: null };
  }
  if (permitted.length > 0) return none('ALL_CLOSED');
  const seesAll = userRole === RoleEnum.OWNER || userRole === RoleEnum.ADMIN;
  return none(seesAll ? 'NO_PROJECTS' : 'NONE_ASSIGNED');
}
