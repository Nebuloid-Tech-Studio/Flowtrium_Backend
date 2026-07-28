import { Op, Transaction } from 'sequelize';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import sequelize from '../config/database';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { Department } from '../models/department.model';
import { UserQuery } from '../types';

const SALT_ROUNDS = 12;

const USER_INCLUDE = [
  { model: Role, attributes: ['id', 'name', 'description', 'isSystem'] },
  { model: Department, attributes: ['id', 'name'] },
];

function safeAttributes() {
  return { exclude: ['password', 'refreshToken'] };
}

function buildOrgWhere(organizationId: string) {
  return { organizationId };
}

function generateTempPassword(): string {
  const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const lower = 'abcdefghijklmnopqrstuvwxyz';
  const digits = '0123456789';
  const all = upper + lower + digits;

  const chars = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
  ];

  for (let i = 0; i < 9; i++) {
    chars.push(all[crypto.randomInt(all.length)]);
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}

export async function getUsers(organizationId: string, query: UserQuery) {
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
    include: USER_INCLUDE,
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

export async function getUserById(organizationId: string, targetId: number) {
  const user = await User.findOne({
    where: { id: targetId, ...buildOrgWhere(organizationId) },
    attributes: safeAttributes(),
    include: USER_INCLUDE,
  });

  if (!user) {
    throw new Error('User not found');
  }

  return user;
}

async function generateEmployeeCode(organizationId: string): Promise<string> {
  const count = await User.count({ where: { organizationId } });
  const padded = String(count + 1).padStart(4, '0');
  return `EMP-${padded}`;
}

export async function createUser(
  organizationId: string,
  currentUserId: number,
  data: {
    firstName: string;
    lastName: string;
    email: string;
    phoneNumber: string;
    roleId: number;
    departmentId?: number | null;
    designation?: string;
    skills?: string[];
  },
) {
  const existingEmail = await User.findOne({ where: { email: data.email } });
  if (existingEmail) {
    throw new Error('Email already registered');
  }

  const existingPhone = await User.findOne({ where: { phoneNumber: data.phoneNumber } });
  if (existingPhone) {
    throw new Error('Phone number already registered');
  }

  const role = await Role.findOne({
    where: { id: data.roleId, organizationId },
  });
  if (!role) {
    throw new Error('Role not found in your organization');
  }

  if (data.departmentId) {
    const department = await Department.findOne({
      where: { id: data.departmentId, organizationId },
    });
    if (!department) {
      throw new Error('Department not found in your organization');
    }
  }

  return sequelize.transaction(async (t: Transaction) => {
    const employeeCode = await generateEmployeeCode(organizationId);

    const existingCode = await User.findOne({
      where: { employeeCode, organizationId },
      transaction: t,
    });
    if (existingCode) {
      throw new Error('Employee code already exists in your organization');
    }

    const tempPassword = generateTempPassword();
    const hashed = await bcrypt.hash(tempPassword, SALT_ROUNDS);

    const name = `${data.firstName} ${data.lastName}`.trim();

    const user = await User.create(
      {
        firstName: data.firstName,
        lastName: data.lastName,
        name,
        email: data.email,
        phoneNumber: data.phoneNumber,
        password: hashed,
        organizationId,
        roleId: data.roleId,
        departmentId: data.departmentId || null,
        designation: data.designation || null,
        employeeCode,
        skills: data.skills || null,
        createdBy: currentUserId,
        status: 'ACTIVE',
      },
      { transaction: t },
    );

    const result = await User.findByPk(user.id, {
      attributes: safeAttributes(),
      include: USER_INCLUDE,
      transaction: t,
    });

    return {
      ...result!.toJSON(),
      temporaryPassword: tempPassword,
    };
  });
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
    const role = await Role.findByPk(data.roleId);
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
    where: { name: 'OWNER', organizationId },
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

  await user.destroy();
}
