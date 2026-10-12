import { Op } from 'sequelize';
import bcrypt from 'bcryptjs';
import sequelize from '../config/database';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { Department } from '../models/department.model';
import { reassignWorkAndDeleteUser } from './deletion.service';
import { Role as RoleEnum, UserQuery } from '../types';

const SALT_ROUNDS = 12;

const USER_INCLUDE = [
  { model: Role, attributes: ['id', 'name', 'description', 'isSystem'] },
  { model: Department, attributes: ['id', 'name'] },
];

function safeAttributes() {
  return { exclude: ['password', 'refreshToken', 'passwordResetToken', 'tokenExpiresAt'] };
}

function buildOrgWhere(organizationId: string) {
  return { organizationId };
}

const HIDDEN_FROM_MANAGERS = ['Owner', 'Manager', 'SuperAdmin'];

function userIncludeFor(viewerRole: RoleEnum) {
  if (viewerRole !== RoleEnum.MANAGER) {
    return USER_INCLUDE;
  }
  return [
    {
      model: Role,
      attributes: ['id', 'name', 'description', 'isSystem'],
      where: { name: { [Op.notIn]: HIDDEN_FROM_MANAGERS } },
    },
    { model: Department, attributes: ['id', 'name'] },
  ];
}


export async function getUsers(organizationId: string, viewerRole: RoleEnum, query: UserQuery) {
  const page = query.page || 1;
  const limit = query.limit || 20;
  const offset = (page - 1) * limit;

  const where: any = { ...buildOrgWhere(organizationId) };

  if (query.search) {
    where[Op.or] = [
      { name: { [Op.iLike]: `%${query.search}%` } },
      { firstName: { [Op.iLike]: `%${query.search}%` } },
      { lastName: { [Op.iLike]: `%${query.search}%` } },
      { email: { [Op.iLike]: `%${query.search}%` } },
      { employeeCode: { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  if (query.roleId) {
    where.roleId = query.roleId;
  }

  if (query.departmentId) {
    where.departmentId = query.departmentId;
  }

  if (query.status) {
    where.status = query.status;
  }

  const { rows, count } = await User.findAndCountAll({
    where,
    attributes: safeAttributes(),
    include: userIncludeFor(viewerRole),
    limit,
    offset,
    order: [['createdAt', 'DESC']],
  });

  return {
    users: rows,
    pagination: {
      page,
      limit,
      total: count,
      totalPages: Math.ceil(count / limit),
    },
  };
}

export async function getUserById(organizationId: string, viewerRole: RoleEnum, targetId: number) {
  const user = await User.findOne({
    where: { id: targetId, ...buildOrgWhere(organizationId) },
    attributes: safeAttributes(),
    include: userIncludeFor(viewerRole),
  });

  if (!user) {
    throw new Error('User not found');
  }

  return user;
}

/**
 * People the viewer may assign work to. Owners get everyone, Managers get Employees plus
 * themselves, and Employees get only themselves. Returns names only, no contact details.
 */
export async function getAssignableUsers(organizationId: string, viewerId: number, viewerRole: RoleEnum) {
  const where: any = { organizationId, status: 'ACTIVE', deletionScheduledFor: null };
  if (viewerRole === RoleEnum.EMPLOYEE) {
    where.id = viewerId;
  }

  const users = await User.findAll({
    where,
    attributes: ['id', 'name', 'firstName', 'lastName', 'avatar', 'designation'],
    include: [{ model: Role, attributes: ['name'] }],
    order: [['name', 'ASC']],
  });

  if (viewerRole !== RoleEnum.MANAGER) {
    return users;
  }
  return users.filter((u) => u.id === viewerId || !HIDDEN_FROM_MANAGERS.includes(u.role?.name ?? ''));
}


export async function generateEmployeeCode(organizationId: string): Promise<string> {
  const count = await User.count({ where: { organizationId } });
  const padded = String(count + 1).padStart(4, '0');
  return `EMP-${padded}`;
}

export async function updateUser(
  organizationId: string,
  targetId: number,
  data: {
    name?: string;
    email?: string;
    phoneNumber?: string;
    password?: string;
    roleId?: number;
    departmentId?: number | null;
    designation?: string;
    employeeCode?: string;
    status?: string;
  },
) {
  const user = await User.findOne({
    where: { id: targetId, ...buildOrgWhere(organizationId) },
  });

  if (!user) {
    throw new Error('User not found');
  }

  if (data.email && data.email !== user.email) {
    const existing = await User.findOne({ where: { email: data.email, id: { [Op.ne]: targetId } } });
    if (existing) {
      throw new Error('Email already registered');
    }
  }

  if (data.phoneNumber && data.phoneNumber !== user.phoneNumber) {
    const existing = await User.findOne({ where: { phoneNumber: data.phoneNumber, id: { [Op.ne]: targetId } } });
    if (existing) {
      throw new Error('Phone number already registered');
    }
  }

  if (data.roleId) {
    const role = await Role.findOne({
      where: {
        id: data.roleId,
        name: { [Op.notILike]: 'superadmin' },
        [Op.or]: [{ organizationId }, { isSystem: true, organizationId: null }],
      },
    });
    if (!role) {
      throw new Error('Role not found');
    }
  }

  if (data.departmentId !== undefined) {
    if (data.departmentId === null) {
      user.departmentId = null;
    } else {
      const department = await Department.findOne({
        where: { id: data.departmentId, organizationId },
      });
      if (!department) {
        throw new Error('Department not found in your organization');
      }
    }
  }

  if (data.employeeCode) {
    const existing = await User.findOne({
      where: { employeeCode: data.employeeCode, organizationId, id: { [Op.ne]: targetId } },
    });
    if (existing) {
      throw new Error('Employee code already exists in your organization');
    }
  }

  const updateData: any = { ...data };
  if (data.password) {
    updateData.password = await bcrypt.hash(data.password, SALT_ROUNDS);
  }

  await user.update(updateData);

  const result = await User.findByPk(targetId, {
    attributes: safeAttributes(),
    include: USER_INCLUDE,
  });

  return result;
}

export async function deleteUser(organizationId: string, targetId: number, currentUserId: number) {
  if (targetId === currentUserId) {
    throw new Error('Cannot delete yourself');
  }

  const user = await User.findOne({
    where: { id: targetId, ...buildOrgWhere(organizationId) },
  });

  if (!user) {
    throw new Error('User not found');
  }

  const ownerRole = await Role.findOne({
    where: { name: 'Owner', isSystem: true },
  });

  if (ownerRole) {
    const activeOwners = await User.count({
      where: {
        organizationId,
        roleId: ownerRole.id,
        status: 'ACTIVE',
      },
    });

    if (user.roleId === ownerRole.id && activeOwners <= 1) {
      throw new Error('Cannot delete the last Owner in the organization');
    }
  }

  // A plain delete would cascade away every project this user created, owns or manages;
  // their work goes to the Owner performing the deletion instead.
  await sequelize.transaction((transaction) => reassignWorkAndDeleteUser(user, currentUserId, transaction));
}
