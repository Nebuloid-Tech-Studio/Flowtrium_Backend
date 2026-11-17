import { Op } from 'sequelize';
import sequelize from '../config/database';
import { Department } from '../models/department.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { Project } from '../models/project.model';
import { ProjectStatus } from '../models/project-status.model';
import { ProjectStatus as ProjectStatusEnum } from '../types';
import { Transaction } from 'sequelize';

const HEAD_CANDIDATE_ATTRIBUTES = ['id', 'name', 'email', 'designation'];

const DEPARTMENT_INCLUDE = [
  {
    model: User,
    as: 'headOfDepartment',
    attributes: ['id', 'name', 'email', 'avatar'],
  },
  {
    model: User,
    as: 'creator',
    attributes: ['id', 'name'],
  },
  {
    model: User,
    as: 'updater',
    attributes: ['id', 'name'],
  },
  {
    model: Department,
    as: 'parentDepartment',
    attributes: ['id', 'name', 'code'],
  },
];

const MEMBER_ATTRIBUTES = ['id', 'name', 'email', 'designation', 'avatar'];

async function enrichDepartment(dept: Department) {
  const json = dept.toJSON();

  const employeeCount = await User.count({
    where: { departmentId: dept.id, organizationId: dept.organizationId },
  });

  const managerRole = await Role.findOne({
    where: { name: 'Manager', isSystem: true, organizationId: null },
  });

  let managerCount = 0;
  if (managerRole) {
    managerCount = await User.count({
      where: {
        departmentId: dept.id,
        organizationId: dept.organizationId,
        roleId: managerRole.id,
      },
    });
  }

  const activeProjects = await Project.count({
    where: {
      departmentId: dept.id,
      organizationId: dept.organizationId,
      archivedAt: null,
      [Op.or]: [
        { status: { [Op.ne]: ProjectStatusEnum.COMPLETED } },
        { status: null },
      ],
    },
    include: [
      {
        model: ProjectStatus,
        as: 'projectStatus',
        required: false,
        where: { isCompleted: false },
      },
    ],
  });

  return {
    ...json,
    stats: {
      employees: employeeCount,
      managers: managerCount,
      activeProjects,
      performance: 0,
    },
  };
}

export async function getDepartments(
  organizationId: string,
  query: { page?: number; limit?: number; search?: string; status?: string },
) {
  const page = query.page || 1;
  const limit = query.limit || 20;
  const offset = (page - 1) * limit;

  const where: any = { organizationId };

  if (query.search) {
    where[Op.or] = [
      { name: { [Op.iLike]: `%${query.search}%` } },
      { code: { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  if (query.status) {
    where.status = query.status;
  }

  const { rows, count } = await Department.findAndCountAll({
    where,
    include: DEPARTMENT_INCLUDE,
    limit,
    offset,
    order: [['name', 'ASC']],
  });

  const departments = await Promise.all(rows.map(enrichDepartment));

  return {
    departments,
    meta: {
      page,
      limit,
      total: count,
      totalPages: Math.ceil(count / limit),
    },
  };
}

export async function getDepartmentById(organizationId: string, id: number) {
  const department = await Department.findOne({
    where: { id, organizationId },
    include: DEPARTMENT_INCLUDE,
  });

  if (!department) {
    throw new Error('Department not found');
  }

  const members = await User.findAll({
    where: { departmentId: id, organizationId },
    attributes: MEMBER_ATTRIBUTES,
    include: [{ model: Role, attributes: ['id', 'name'] }],
    order: [['name', 'ASC']],
  });

  const enriched = await enrichDepartment(department);

  return { ...enriched, members };
}

export async function getDepartmentOptions(organizationId: string) {
  const departments = await Department.findAll({
    where: { organizationId },
    attributes: ['id', 'name', 'code'],
    order: [['name', 'ASC']],
  });

  return departments;
}

/** Trimmed, de-duplicated (ignoring case) job titles, at most 50 of up to 100 characters each. */
function cleanDesignations(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const title = item.trim().replace(/\s+/g, ' ').slice(0, 100);
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    out.push(title);
    if (out.length === 50) break;
  }
  return out;
}

export async function createDepartment(
  organizationId: string,
  currentUserId: number,
  data: {
    name: string;
    code?: string;
    description?: string;
    headOfDepartmentId?: number | null;
    parentDepartmentId?: number | null;
    status?: string;
    designations?: string[];
  },
) {
  const existing = await Department.findOne({
    where: { name: data.name, organizationId },
  });
  if (existing) {
    throw new Error('Department with this name already exists in your organization');
  }

  let code = data.code?.trim().toUpperCase() || '';

  if (!code) {
    const prefix = data.name
      .replace(/[^a-zA-Z]/g, '')
      .substring(0, 3)
      .toUpperCase();
    code = prefix;
    let counter = 1;
    while (await Department.findOne({ where: { code, organizationId } })) {
      code = `${prefix}${String(counter).padStart(3, '0')}`;
      counter++;
    }
  } else {
    const existingCode = await Department.findOne({
      where: { code, organizationId },
    });
    if (existingCode) {
      throw new Error('Department with this code already exists in your organization');
    }
  }

  if (data.headOfDepartmentId) {
    const headUser = await User.findOne({
      where: { id: data.headOfDepartmentId, organizationId },
    });
    if (!headUser) {
      throw new Error('Department head not found in your organization');
    }
  }

  const department = await Department.create({
    name: data.name,
    code,
    description: data.description || null,
    headOfDepartmentId: data.headOfDepartmentId || null,
    parentDepartmentId: data.parentDepartmentId || null,
    organizationId,
    createdBy: currentUserId,
    status: data.status || 'ACTIVE',
    designations: cleanDesignations(data.designations),
  });

  const result = await Department.findByPk(department.id, {
    include: DEPARTMENT_INCLUDE,
  });

  return enrichDepartment(result!);
}

export async function updateDepartment(
  organizationId: string,
  id: number,
  data: {
    name?: string;
    code?: string;
    description?: string | null;
    headOfDepartmentId?: number | null;
    parentDepartmentId?: number | null;
    status?: string;
    designations?: string[];
  },
) {
  const department = await Department.findOne({
    where: { id, organizationId },
  });

  if (!department) {
    throw new Error('Department not found');
  }

  if (data.parentDepartmentId !== undefined && data.parentDepartmentId !== null) {
    if (data.parentDepartmentId === id) {
      throw new Error('A department cannot be its own parent');
    }
  }

  if (data.name && data.name !== department.name) {
    const existing = await Department.findOne({
      where: { name: data.name, organizationId, id: { [Op.ne]: id } },
    });
    if (existing) {
      throw new Error('Department with this name already exists in your organization');
    }
  }

  if (data.code && data.code !== department.code) {
    const existing = await Department.findOne({
      where: { code: data.code, organizationId, id: { [Op.ne]: id } },
    });
    if (existing) {
      throw new Error('Department with this code already exists in your organization');
    }
  }

  if (data.headOfDepartmentId !== undefined && data.headOfDepartmentId !== null) {
    const headUser = await User.findOne({
      where: { id: data.headOfDepartmentId, organizationId },
    });
    if (!headUser) {
      throw new Error('Department head not found in your organization');
    }
  }

  const updateData: Record<string, unknown> = {};
  if (data.name !== undefined) updateData.name = data.name;
  if (data.code !== undefined) updateData.code = data.code;
  if (data.description !== undefined) updateData.description = data.description;
  if (data.headOfDepartmentId !== undefined) updateData.headOfDepartmentId = data.headOfDepartmentId;
  if (data.parentDepartmentId !== undefined) updateData.parentDepartmentId = data.parentDepartmentId;
  if (data.status !== undefined) updateData.status = data.status;
  if (data.designations !== undefined) updateData.designations = cleanDesignations(data.designations);

  await department.update(updateData);

  const result = await Department.findByPk(id, {
    include: DEPARTMENT_INCLUDE,
  });

  return enrichDepartment(result!);
}

export async function addDepartmentMembers(
  organizationId: string,
  departmentId: number,
  userIds: number[],
) {
  const department = await Department.findOne({
    where: { id: departmentId, organizationId },
  });

  if (!department) {
    throw new Error('Department not found');
  }

  const users = await User.findAll({
    where: { id: userIds, organizationId },
    attributes: ['id'],
  });

  if (users.length !== userIds.length) {
    throw new Error('Some users not found in your organization');
  }

  await sequelize.transaction(async (t: Transaction) => {
    await User.update(
      { departmentId },
      { where: { id: userIds, organizationId }, transaction: t },
    );
  });

  return { addedCount: userIds.length };
}

export async function removeDepartmentMember(
  organizationId: string,
  departmentId: number,
  userId: number,
) {
  const department = await Department.findOne({
    where: { id: departmentId, organizationId },
  });

  if (!department) {
    throw new Error('Department not found');
  }

  const user = await User.findOne({
    where: { id: userId, organizationId, departmentId },
    attributes: ['id'],
  });

  if (!user) {
    const userExists = await User.findOne({
      where: { id: userId, organizationId },
      attributes: ['id'],
    });
    if (!userExists) {
      throw new Error('User not found in your organization');
    }
    throw new Error('User is not a member of this department');
  }

  await User.update(
    { departmentId: null },
    { where: { id: userId, organizationId } },
  );
}

export async function getAvailableUsers(organizationId: string) {
  const users = await User.findAll({
    where: { organizationId, departmentId: null },
    attributes: ['id', 'name', 'email', 'designation'],
    order: [['name', 'ASC']],
  });

  return users;
}

export async function getDepartmentHeadCandidates(
  organizationId: string,
  departmentId?: number | null,
) {
  if (departmentId) {
    return User.findAll({
      where: { departmentId, organizationId },
      attributes: HEAD_CANDIDATE_ATTRIBUTES,
      order: [['name', 'ASC']],
    });
  }

  return User.findAll({
    where: { organizationId },
    attributes: HEAD_CANDIDATE_ATTRIBUTES,
    order: [['name', 'ASC']],
  });
}

export async function deleteDepartment(organizationId: string, id: number) {
  const department = await Department.findOne({
    where: { id, organizationId },
  });

  if (!department) {
    throw new Error('Department not found');
  }

  const userCount = await User.count({
    where: { departmentId: id, organizationId },
  });

  if (userCount > 0) {
    throw new Error('Department has assigned users');
  }

  await department.destroy();
}

export async function createDefaultDepartments(
  organizationId: string,
  transaction: Transaction,
): Promise<void> {
  const defaults = [
    { name: 'Engineering', code: 'ENG', description: 'Engineering and development team' },
    { name: 'Design', code: 'DES', description: 'Design and creative team' },
    { name: 'Marketing', code: 'MKT', description: 'Marketing and communications team' },
    { name: 'Human Resources', code: 'HR', description: 'Human resources and people operations' },
    { name: 'Sales', code: 'SAL', description: 'Sales and business development team' },
  ];

  for (const dept of defaults) {
    await Department.create(
      {
        name: dept.name,
        code: dept.code,
        description: dept.description,
        organizationId,
        status: 'ACTIVE',
      },
      { transaction },
    );
  }
}
