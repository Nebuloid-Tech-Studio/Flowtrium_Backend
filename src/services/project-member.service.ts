import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { User } from '../models/user.model';
import { ProjectMemberRole } from './task-authorization.service';
import sequelize from '../config/database';
import { notifyAddedToProject, notifyRemovedFromProject } from './task-notifications.service';
import { recordActivity } from './activity-event.service';
import { Role } from '../models/role.model';
import { Role as RoleEnum } from '../types';
import { coManagerPermissionsFor } from './project-co-manager.service';
import { canSeeProject } from './project-visibility.service';

export interface MemberActor {
  userId: number;
  role: RoleEnum;
}

const MANAGEMENT_ROLE_NAMES = ['owner', 'manager'];
// Project roles that let their holder manage the project and approve its tasks.
const MANAGING_PROJECT_ROLES: string[] = [ProjectMemberRole.OWNER, ProjectMemberRole.MANAGER];

/**
 * The Owner manages the members of every project; a Manager only of the projects they run.
 * Having the general "edit projects" permission is not enough on its own.
 */
async function assertCanManageMembers(
  organizationId: string,
  projectId: string,
  actor: MemberActor,
  options: { coManagerCanAdd?: boolean } = {},
): Promise<void> {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['id', 'managerId'],
  });
  if (!project) {
    throw new Error('Project not found');
  }
  const runsProject = actor.role === RoleEnum.MANAGER && project.managerId === actor.userId;
  if (actor.role === RoleEnum.OWNER || runsProject) return;
  // A co-manager may add people only when the project manager granted "add employees".
  if (options.coManagerCanAdd && actor.role === RoleEnum.MANAGER) {
    const perms = await coManagerPermissionsFor(organizationId, projectId, actor.userId);
    if (perms?.canAddEmployees) return;
  }
  throw new Error('Forbidden');
}

const MEMBER_USER_ATTRIBUTES = ['id', 'name', 'email', 'avatar'];

interface ProjectMemberDto {
  userId: number;
  name: string | null;
  email: string | null;
  avatar: string | null;
  roleInProject: string | null;
  projectId: string;
}

function toProjectMemberDto(member: ProjectMember): ProjectMemberDto {
  const user = (member as any).user as User | null;
  return {
    userId: member.userId,
    name: user?.name ?? null,
    email: user?.email ?? null,
    avatar: user?.avatar ?? null,
    roleInProject: member.roleInProject,
    projectId: member.projectId,
  };
}

async function assertProjectInOrganization(organizationId: string, projectId: string): Promise<void> {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['id'],
  });
  if (!project) {
    throw new Error('Project not found');
  }
}

export async function listProjectMembers(organizationId: string, projectId: string, viewer?: MemberActor) {
  await assertProjectInOrganization(organizationId, projectId);
  if (viewer && !(await canSeeProject(organizationId, viewer.role, viewer.userId, projectId))) {
    throw new Error('Project not found');
  }

  const members = await ProjectMember.findAll({
    where: { projectId, organizationId },
    include: [{ model: User, as: 'user', attributes: MEMBER_USER_ATTRIBUTES }],
    order: [['joinedAt', 'ASC']],
  });

  return members.map(toProjectMemberDto);
}

export async function addProjectMember(
  organizationId: string,
  projectId: string,
  userId: number,
  roleInProject: string | null | undefined,
  actor: MemberActor,
) {
  await assertCanManageMembers(organizationId, projectId, actor, { coManagerCanAdd: true });

  const user = await User.findOne({
    where: { id: userId, organizationId, status: 'ACTIVE' },
    attributes: MEMBER_USER_ATTRIBUTES,
    include: [{ model: Role, attributes: ['name'] }],
  });
  const targetIsManagement = MANAGEMENT_ROLE_NAMES.includes((user?.role?.name ?? '').toLowerCase());
  // A Manager works with staff only: Owners and other Managers are not theirs to add.
  const hiddenFromActor = actor.role === RoleEnum.MANAGER && targetIsManagement && userId !== actor.userId;
  if (!user || hiddenFromActor) {
    throw new Error('User not found in your organization');
  }

  const role = roleInProject || ProjectMemberRole.MEMBER;
  // A managing project role carries approval rights, so only the Owner hands it out,
  // and only to someone who is an Owner or Manager in the organization.
  if (MANAGING_PROJECT_ROLES.includes(role) && (actor.role !== RoleEnum.OWNER || !targetIsManagement)) {
    throw new Error('This person cannot be given a managing role on the project');
  }

  const existing = await ProjectMember.findOne({
    where: { projectId, userId, organizationId },
  });
  if (existing) {
    throw new Error('User is already a member of this project');
  }

  const member = await sequelize.transaction(async (t) => {
    return ProjectMember.create(
      {
        organizationId,
        projectId,
        userId,
        roleInProject: role,
      },
      { transaction: t },
    );
  });

  void notifyAddedToProject(organizationId, projectId, userId, actor.userId);
  void recordActivity({
    organizationId,
    userId: actor.userId,
    action: 'PROJECT_MEMBER_ADDED',
    projectId,
    subject: user.name,
    details: { memberId: userId, roleInProject: role },
  });

  const full = await ProjectMember.findByPk(member.id, {
    include: [{ model: User, as: 'user', attributes: MEMBER_USER_ATTRIBUTES }],
  });

  return toProjectMemberDto(full!);
}

export async function removeProjectMember(
  organizationId: string,
  projectId: string,
  userId: number,
  actor: MemberActor,
) {
  await assertCanManageMembers(organizationId, projectId, actor);

  const membership = await ProjectMember.findOne({
    where: { projectId, userId, organizationId },
  });
  if (!membership) {
    throw new Error('User is not a member of this project');
  }

  await sequelize.transaction(async (t) => {
    await membership.destroy({ transaction: t });
  });
  // Sent once they are really out, so it is worded by the access they have left.
  void notifyRemovedFromProject(organizationId, projectId, userId, actor.userId);

  const removed = await User.findByPk(userId, { attributes: ['name'] });
  void recordActivity({
    organizationId,
    userId: actor.userId,
    action: 'PROJECT_MEMBER_REMOVED',
    projectId,
    subject: removed?.name ?? null,
    details: { memberId: userId },
  });
  return { removed: true };
}
/**
 * Someone given a task joins the project's team as a Member, so the Team tab shows everyone
 * working on it. The project's manager, Owners (who see every project) and existing members are
 * left as they are. Best-effort: a failure here never undoes the assignment.
 */
export async function addAssigneeToTeam(
  organizationId: string,
  projectId: string,
  userId: number,
  actorId: number,
): Promise<void> {
  try {
    const [project, user, existing] = await Promise.all([
      Project.findOne({ where: { id: projectId, organizationId }, attributes: ['id', 'managerId'] }),
      User.findOne({
        where: { id: userId, organizationId },
        attributes: ['id', 'name'],
        include: [{ model: Role, attributes: ['name'] }],
      }),
      ProjectMember.findOne({ where: { projectId, userId, organizationId }, attributes: ['id'] }),
    ]);
    if (!project || !user || existing || project.managerId === userId) return;
    if ((user.role?.name ?? '').toLowerCase() === 'owner') return;

    // No separate "added to the project" notice: the assignment notification names the project.
    await ProjectMember.create({ organizationId, projectId, userId, roleInProject: ProjectMemberRole.MEMBER });
    void recordActivity({
      organizationId,
      userId: actorId,
      action: 'PROJECT_MEMBER_ADDED',
      projectId,
      subject: user.name,
      details: { memberId: userId, roleInProject: ProjectMemberRole.MEMBER, reason: 'assigned a task' },
    });
  } catch (err) {
    console.error('Failed to add the assignee to the project team:', err);
  }
}
