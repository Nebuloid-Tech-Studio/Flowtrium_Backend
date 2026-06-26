import { Op } from 'sequelize';
import { Project } from '../models/project.model';
import { User } from '../models/user.model';
import { Role, ProjectStatus, ProjectPriority } from '../types';

interface ProjectQuery {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  priority?: string;
}

interface CreateProjectInput {
  name: string;
  description?: string;
  status?: ProjectStatus;
  priority?: ProjectPriority;
  managerId: number;
  startDate?: string;
  deadline?: string;
}

interface UpdateProjectInput {
  name?: string;
  description?: string;
  status?: ProjectStatus;
  priority?: ProjectPriority;
  managerId?: number;
  startDate?: string;
  deadline?: string;
}

export async function createProject(currentUserRole: Role, currentUserId: number, data: CreateProjectInput) {
  if (currentUserRole !== Role.OWNER && currentUserRole !== Role.MANAGER) {
    throw new Error('Forbidden');
  }

  const manager = await User.findByPk(data.managerId);
  if (!manager) {
    throw new Error('Manager not found');
  }

  const project = await Project.create({
    ...data,
    createdBy: currentUserId,
  });

  return project;
}

export async function getProjects(currentUserRole: Role, currentUserId: number, query: ProjectQuery) {
  const page = query.page || 1;
  const limit = query.limit || 20;
  const offset = (page - 1) * limit;

  const where: any = {};

  if (currentUserRole === Role.MANAGER) {
    where.managerId = currentUserId;
  }

  if (query.search) {
    where[Op.or] = [
      { name: { [Op.iLike]: `%${query.search}%` } },
      { description: { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  if (query.status) {
    where.status = query.status;
  }

  if (query.priority) {
    where.priority = query.priority;
  }

  const { rows, count } = await Project.findAndCountAll({
    where,
    limit,
    offset,
    order: [['createdAt', 'DESC']],
    include: [
      { model: User, as: 'manager', attributes: ['id', 'name', 'email'] },
      { model: User, as: 'creator', attributes: ['id', 'name', 'email'] },
    ],
  });

  return {
    projects: rows,
    pagination: {
      page,
      limit,
      total: count,
      totalPages: Math.ceil(count / limit),
    },
  };
}

export async function getProjectById(currentUserRole: Role, currentUserId: number, projectId: string) {
  const project = await Project.findByPk(projectId, {
    include: [
      { model: User, as: 'manager', attributes: ['id', 'name', 'email'] },
      { model: User, as: 'creator', attributes: ['id', 'name', 'email'] },
    ],
  });

  if (!project) {
    throw new Error('Project not found');
  }

  if (currentUserRole === Role.MANAGER && project.managerId !== currentUserId) {
    throw new Error('Forbidden');
  }

  return project;
}

export async function updateProject(currentUserRole: Role, currentUserId: number, projectId: string, data: UpdateProjectInput) {
  if (currentUserRole !== Role.OWNER && currentUserRole !== Role.MANAGER) {
    throw new Error('Forbidden');
  }

  const project = await Project.findByPk(projectId);
  if (!project) {
    throw new Error('Project not found');
  }

  if (currentUserRole === Role.MANAGER && project.managerId !== currentUserId) {
    throw new Error('Forbidden');
  }

  if (data.managerId) {
    const manager = await User.findByPk(data.managerId);
    if (!manager) {
      throw new Error('Manager not found');
    }
  }

  await project.update(data);
  return project;
}

export async function deleteProject(currentUserRole: Role, currentUserId: number, projectId: string) {
  if (currentUserRole !== Role.OWNER && currentUserRole !== Role.MANAGER) {
    throw new Error('Forbidden');
  }

  const project = await Project.findByPk(projectId);
  if (!project) {
    throw new Error('Project not found');
  }

  if (currentUserRole === Role.MANAGER && project.managerId !== currentUserId) {
    throw new Error('Forbidden');
  }

  await project.destroy();
}
