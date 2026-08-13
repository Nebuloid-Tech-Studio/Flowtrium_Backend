import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { User } from '../models/user.model';
import { ProjectMemberRole } from './task-authorization.service';
import sequelize from '../config/database';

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

export async function listProjectMembers(organizationId: string, projectId: string) {
  await assertProjectInOrganization(organizationId, projectId);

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
  roleInProject?: string | null,
) {
  await assertProjectInOrganization(organizationId, projectId);

  const user = await User.findOne({
    where: { id: userId, organizationId },
    attributes: MEMBER_USER_ATTRIBUTES,
  });
  if (!user) {
    throw new Error('User not found in your organization');
  }

  const role = roleInProject || ProjectMemberRole.MEMBER;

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

  const full = await ProjectMember.findByPk(member.id, {
    include: [{ model: User, as: 'user', attributes: MEMBER_USER_ATTRIBUTES }],
  });

  return toProjectMemberDto(full!);
}

export async function removeProjectMember(
  organizationId: string,
  projectId: string,
  userId: number,
) {
  await assertProjectInOrganization(organizationId, projectId);

  const membership = await ProjectMember.findOne({
    where: { projectId, userId, organizationId },
  });
  if (!membership) {
    throw new Error('User is not a member of this project');
  }

  await sequelize.transaction(async (t) => {
    await membership.destroy({ transaction: t });
  });

  return { removed: true };
}