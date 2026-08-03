import { Op, Transaction } from 'sequelize';
import bcrypt from 'bcryptjs';
import sequelize from '../config/database';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { RolePermission } from '../models/role-permission.model';
import { OrganizationSetting } from '../models/organization.model';
import { generateAccessToken, generateRefreshToken, verifyRefreshToken } from '../utils/jwt';
import { JwtPayload, TokenResponse, Role as RoleEnum, DayOfWeek, ShiftType } from '../types';
import { createDefaultDepartments } from './department.service';
import { OrganizationWorkingSchedule } from '../models/organization-working-schedule.model';
import { OrganizationNonWorkingDay } from '../models/organization-non-working-day.model';
import { ProjectStatus } from '../models/project-status.model';
import { OrganizationApprovalWorkflow } from '../models/organization-approval-workflow.model';
import { OrganizationProjectDefault } from '../models/organization-project-default.model';
import { createDefaultTaskStatuses } from './task-status.service';

const SALT_ROUNDS = 12;

async function getRoleName(roleId: number): Promise<string> {
  const role = await Role.findByPk(roleId, { attributes: ['name'] });
  if (!role) {
    throw new Error('Role not found');
  }
  return role.name.toUpperCase();
}

async function cloneSystemRoles(organizationId: string, transaction: Transaction): Promise<Record<string, number>> {
  const systemRoles = await Role.findAll({ where: { isSystem: true }, transaction });
  const roleMap: Record<string, number> = {};

  for (const sr of systemRoles) {
    const cloned = await Role.create({
      name: sr.name.toUpperCase(),
      description: sr.description,
      organizationId,
      isSystem: false,
    }, { transaction });

    const systemPermissions = await RolePermission.findAll({
      where: { roleId: sr.id },
      attributes: ['permissionId', 'accessLevel'],
      transaction,
    });

    if (systemPermissions.length > 0) {
      await RolePermission.bulkCreate(
        systemPermissions.map((rp) => ({
          roleId: cloned.id,
          permissionId: rp.permissionId,
          accessLevel: rp.accessLevel,
        })),
        { transaction },
      );
    }

    roleMap[sr.name.toUpperCase()] = cloned.id;
  }

  return roleMap;
}

export async function signup(
  firstName: string,
  lastName: string,
  phoneNumber: string,
  email: string,
  password: string,
  companyName: string,
  businessAddress: string,
): Promise<TokenResponse> {
  const existingEmail = await User.findOne({ where: { email } });
  if (existingEmail) {
    throw new Error('Email already registered');
  }

  const existingPhone = await User.findOne({ where: { phoneNumber } });
  if (existingPhone) {
    throw new Error('Phone number already registered');
  }

  const hashed = await bcrypt.hash(password, SALT_ROUNDS);

  return sequelize.transaction(async (t: Transaction) => {
    const org = await OrganizationSetting.create(
      { companyName, businessAddress },
      { transaction: t },
    );

    const roleMap = await cloneSystemRoles(org.id, t);

    const ownerRoleId = roleMap['OWNER'];
    if (!ownerRoleId) {
      throw new Error('Failed to create Owner role');
    }

    await createDefaultDepartments(org.id, t);

    const name = `${firstName} ${lastName}`.trim();

    const user = await User.create(
      {
        firstName,
        lastName,
        name,
        phoneNumber,
        email,
        password: hashed,
        organizationId: org.id,
        roleId: ownerRoleId,
      },
      { transaction: t },
    );

    const defaultStatuses = [
      { name: 'Planning', description: 'Initial planning and requirement gathering', color: '#3B82F6', sortOrder: 1, isDefault: true, isCompleted: false },
      { name: 'In Progress', description: 'Actively being worked on', color: '#F97316', sortOrder: 2, isDefault: false, isCompleted: false },
      { name: 'Review', description: 'Under review or quality assurance', color: '#8B5CF6', sortOrder: 3, isDefault: false, isCompleted: false },
      { name: 'On Hold', description: 'Paused or blocked', color: '#EF4444', sortOrder: 4, isDefault: false, isCompleted: false },
      { name: 'Completed', description: 'Work has been completed', color: '#22C55E', sortOrder: 5, isDefault: false, isCompleted: true },
      { name: 'Archived', description: 'No longer active', color: '#6B7280', sortOrder: 6, isDefault: false, isCompleted: false },
    ];

    for (const status of defaultStatuses) {
      await ProjectStatus.create(
        {
          ...status,
          organizationId: org.id,
          createdBy: user.id,
        },
        { transaction: t },
      );
    }

    await createDefaultTaskStatuses(org.id, user.id, t);

    await OrganizationApprovalWorkflow.create(
      {
        organizationId: org.id,
        createdBy: user.id,
      },
      { transaction: t },
    );

    await OrganizationProjectDefault.create(
      {
        organizationId: org.id,
        defaultProjectManagerId: user.id,
        createdBy: user.id,
      },
      { transaction: t },
    );

    await OrganizationWorkingSchedule.create(
      {
        organizationId: org.id,
        startTime: '09:00',
        endTime: '18:00',
        shiftType: ShiftType.CUSTOM,
      },
      { transaction: t },
    );

    await OrganizationNonWorkingDay.bulkCreate(
      [
        { organizationId: org.id, dayOfWeek: DayOfWeek.SATURDAY },
        { organizationId: org.id, dayOfWeek: DayOfWeek.SUNDAY },
      ],
      { transaction: t },
    );

    const payload: JwtPayload = {
      userId: user.id,
      email: user.email,
      role: RoleEnum.OWNER,
      orgId: org.id,
    };

    const accessToken = generateAccessToken(payload);
    const refreshToken = generateRefreshToken(payload);

    await user.update({ refreshToken }, { transaction: t });

    return { accessToken, refreshToken };
  });
}

export async function signin(email: string, password: string): Promise<TokenResponse> {
  const user = await User.findOne({ where: { email } });
  if (!user) {
    throw new Error('Invalid email or password');
  }

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) {
    throw new Error('Invalid email or password');
  }

  const roleName = await getRoleName(user.roleId);

  const payload: JwtPayload = {
    userId: user.id,
    email: user.email,
    role: roleName as RoleEnum,
    orgId: user.organizationId,
  };

  const accessToken = generateAccessToken(payload);
  const refreshToken = generateRefreshToken(payload);

  await user.update({ refreshToken, lastLogin: new Date() });

  return { accessToken, refreshToken };
}

export async function refresh(token: string): Promise<TokenResponse> {
  let payload: JwtPayload;
  try {
    payload = verifyRefreshToken(token);
  } catch {
    throw new Error('Invalid or expired refresh token');
  }

  const user = await User.findByPk(payload.userId);
  if (!user || user.refreshToken !== token) {
    throw new Error('Refresh token revoked');
  }

  const roleName = await getRoleName(user.roleId);

  const newPayload: JwtPayload = {
    userId: user.id,
    email: user.email,
    role: roleName as RoleEnum,
    orgId: user.organizationId,
  };

  const accessToken = generateAccessToken(newPayload);
  const refreshToken = generateRefreshToken(newPayload);

  await user.update({ refreshToken });

  return { accessToken, refreshToken };
}

export async function updateProfile(userId: number, data: { name?: string; email?: string; phoneNumber?: string }): Promise<User> {
  if (data.email) {
    const existing = await User.findOne({ where: { email: data.email, id: { [Op.ne]: userId } } });
    if (existing) {
      throw new Error('Email already registered');
    }
  }
  if (data.phoneNumber) {
    const existing = await User.findOne({ where: { phoneNumber: data.phoneNumber, id: { [Op.ne]: userId } } });
    if (existing) {
      throw new Error('Phone number already registered');
    }
  }
  const user = await User.findByPk(userId);
  if (!user) {
    throw new Error('User not found');
  }
  await user.update(data);
  return user;
}

export async function logout(userId: number): Promise<void> {
  await User.update({ refreshToken: null }, { where: { id: userId } });
}
