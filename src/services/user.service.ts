import { Op } from 'sequelize';
import bcrypt from 'bcryptjs';
import sequelize from '../config/database';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { Department } from '../models/department.model';
import { reassignWorkAndDeleteUser } from './deletion.service';
import { Role as RoleEnum, UserQuery } from '../types';
import { OrganizationSetting } from '../models/organization.model';
import { generatePasswordResetToken } from './auth.service';
import { sendPasswordResetEmail } from './email.service';
import { getAccessBlock } from '../utils/account-status';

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
    attributes: ['id', 'name', 'firstName', 'lastName', 'email', 'avatar', 'designation'],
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
    skills?: string[];
    employeeCode?: string;
    status?: string;
  },
  actorId?: number,
) {
  const user = await User.findOne({
    where: { id: targetId, ...buildOrgWhere(organizationId) },
  });

  if (!user) {
    throw new Error('User not found');
  }

  // The stored address is only touched by an explicit change. An omitted, blank, or case-only-different email leaves
  // the stored spelling exactly as it is, so an unrelated edit can never rewrite it.
  const requestedEmail = typeof data.email === 'string' ? data.email.trim() : '';
  const emailChanged = requestedEmail !== '' && requestedEmail.toLowerCase() !== (user.email ?? '').trim().toLowerCase();
  if (emailChanged) {
    const existing = await User.findOne({ where: { email: requestedEmail.toLowerCase(), id: { [Op.ne]: targetId } } });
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

  if (data.roleId && data.roleId !== user.roleId) {
    // Changing roles: nobody changes their own, the Owner's stays, and nobody is made Owner.
    if (actorId !== undefined && actorId === targetId) {
      throw new Error('You cannot change your own role');
    }
    const current = await Role.findByPk(user.roleId, { attributes: ['name'] });
    if ((current?.name ?? '').toLowerCase() === 'owner') {
      throw new Error("The Owner's role cannot be changed");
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
    if (data.roleId !== user.roleId && ['owner', 'superadmin'].includes(role.name.toLowerCase())) {
      throw new Error('Nobody can be made Owner from this screen');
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
  // Write the email only when it really changed, in the lowercase form the rest of the application stores.
  if (emailChanged) updateData.email = requestedEmail.toLowerCase();
  else delete updateData.email;
  if (data.skills !== undefined) {
    const uniqueSkills = new Map<string, string>();
    for (const skill of data.skills) {
      const name = skill.trim().replace(/\s+/g, ' ');
      if (name) uniqueSkills.set(name.toLowerCase(), name);
    }
    updateData.skills = [...uniqueSkills.values()];
  }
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

/**
 * Who may reset the password of, or delete, whom:
 * - an Owner: Managers and every staff role (Employee, Freelancer, the organization's own roles);
 * - a Manager: staff roles only;
 * - nobody: an Owner or the Super Admin, and nobody themselves.
 */
function canManage(actorRole: RoleEnum, targetRoleName: string): boolean {
  const target = targetRoleName.toLowerCase();
  if (target === 'superadmin' || target === 'owner') {
    return false;
  }
  if (actorRole === RoleEnum.OWNER) {
    return true;
  }
  return actorRole === RoleEnum.MANAGER && target !== 'manager';
}

async function findManageableUser(
  organizationId: string,
  targetId: number,
  actorId: number,
  actorRole: RoleEnum,
  selfMessage: string,
): Promise<User> {
  if (targetId === actorId) {
    throw new Error(selfMessage);
  }
  const user = await User.findOne({
    where: { id: targetId, ...buildOrgWhere(organizationId) },
    include: [
      { model: Role, attributes: ['name'] },
      { model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] },
    ],
  });
  // A Manager cannot see Owners or other Managers at all, so to them such a user does not exist.
  const hiddenFromActor = actorRole === RoleEnum.MANAGER && HIDDEN_FROM_MANAGERS.includes(user?.role?.name ?? '');
  if (!user || hiddenFromActor) {
    throw new Error('User not found');
  }
  if (!canManage(actorRole, user.role?.name ?? '')) {
    throw new Error('You cannot manage this user');
  }
  return user;
}

export async function deleteUser(organizationId: string, targetId: number, currentUserId: number, actorRole: RoleEnum) {
  const user = await findManageableUser(organizationId, targetId, currentUserId, actorRole, 'Cannot delete yourself');

  // A plain delete would cascade away every project this user created, owns or manages;
  // their work goes to the person performing the deletion instead.
  await sequelize.transaction((transaction) => reassignWorkAndDeleteUser(user, currentUserId, transaction));
}

/** Emails the user a link to choose a new password. Their current password keeps working until they use it. */
export async function sendUserPasswordReset(
  organizationId: string,
  targetId: number,
  actorId: number,
  actorRole: RoleEnum,
): Promise<{ email: string }> {
  const user = await findManageableUser(organizationId, targetId, actorId, actorRole, 'Use your profile to change your own password');
  if (getAccessBlock(user)) {
    throw new Error('This account is deactivated or scheduled for deletion');
  }

  const token = await generatePasswordResetToken(user.id);
  try {
    await sendPasswordResetEmail(user.email, user.firstName, token, user.id);
  } catch (err) {
    console.error('Failed to send password reset email:', err);
    throw new Error('The reset email could not be sent. Please try again later.');
  }
  return { email: user.email };
}

/** Whether `actor` may give a task to `assigneeId`: the same people their assignee list offers. */
export async function canAssignTo(
  organizationId: string,
  actorId: number,
  actorRole: RoleEnum,
  assigneeId: number,
): Promise<boolean> {
  const allowed = await getAssignableUsers(organizationId, actorId, actorRole);
  return allowed.some((user) => user.id === assigneeId);
}

// Copies of the built-in roles that older versions created inside each organization. They are
// never offered in filters; their holders are moved onto the shared roles.
const LEGACY_ROLE_NAMES = ['owner', 'manager', 'employee', 'admin', 'superadmin'];

/** The roles this organization's user list can be filtered by, with their ids. */
export async function getRoleOptions(organizationId: string): Promise<{ id: number; name: string }[]> {
  const roles = await Role.findAll({
    where: {
      [Op.or]: [
        { isSystem: true, organizationId: null, name: { [Op.in]: ['Owner', 'Manager', 'Employee', 'Freelancer'] } },
        { isSystem: false, organizationId },
      ],
    },
    attributes: ['id', 'name', 'isSystem', 'organizationId'],
    order: [['name', 'ASC']],
  });
  return roles
    // The shared roles always stay; only an organization's own copies of the old names are hidden.
    .filter((role) => (role.isSystem && role.organizationId === null) || !LEGACY_ROLE_NAMES.includes(role.name.toLowerCase()))
    .map((role) => ({ id: role.id, name: role.name }));
}
