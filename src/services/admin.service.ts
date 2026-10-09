import { Op } from 'sequelize';
import sequelize from '../config/database';
import { OrganizationSetting } from '../models/organization.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { PLATFORM_ORG_NAME } from '../bootstrap';
import { generatePasswordResetToken } from './auth.service';
import { sendPasswordResetEmail } from './email.service';
import { logAdminAction } from './audit.service';
import { getAccessBlock } from '../utils/account-status';

export type AccountStatus = 'ACTIVE' | 'INACTIVE';

export class AdminError extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
  }
}

export async function listOrganizations() {
  const organizations = await OrganizationSetting.findAll({
    where: { companyName: { [Op.ne]: PLATFORM_ORG_NAME } },
    attributes: [
      'id',
      'companyName',
      'businessAddress',
      'status',
      'deletionScheduledFor',
      'createdAt',
      [
        sequelize.literal('(SELECT COUNT(*) FROM "users" WHERE "users"."organizationId" = "OrganizationSetting"."id")'),
        'userCount',
      ],
    ],
    order: [['createdAt', 'DESC']],
  });

  return organizations.map((org) => {
    const row = org.toJSON() as Record<string, unknown>;
    return { ...row, userCount: Number(row.userCount) };
  });
}

export async function listUsers() {
  return User.findAll({
    attributes: [
      'id',
      'firstName',
      'lastName',
      'email',
      'status',
      'deletionScheduledFor',
      'roleId',
      'organizationId',
      'lastLogin',
      'createdAt',
    ],
    include: [
      { model: Role, attributes: ['name'], where: { name: { [Op.ne]: 'SuperAdmin' } } },
      { model: OrganizationSetting, attributes: ['companyName', 'status'] },
    ],
    order: [['createdAt', 'DESC']],
  });
}

/** Loads a manageable user; the Super Admin's own account is never returned. */
export async function findManagedUser(userId: number): Promise<User> {
  const user = await User.findByPk(userId, {
    include: [
      { model: Role, attributes: ['name'] },
      { model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] },
    ],
  });
  if (!user || user.role?.name === 'SuperAdmin') {
    throw new AdminError('User not found', 404);
  }
  return user;
}

/** Loads a manageable organization; the internal platform organization is never returned. */
export async function findManagedOrganization(organizationId: string): Promise<OrganizationSetting> {
  const organization = await OrganizationSetting.findByPk(organizationId);
  if (!organization || organization.companyName === PLATFORM_ORG_NAME) {
    throw new AdminError('Organization not found', 404);
  }
  return organization;
}

export async function setUserStatus(userId: number, status: AccountStatus, actorEmail: string) {
  const user = await findManagedUser(userId);
  // Clearing the refresh token ends the user's session on their next request.
  await user.update(status === 'INACTIVE' ? { status, refreshToken: null } : { status });
  await logAdminAction(
    actorEmail,
    status === 'ACTIVE' ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
    'USER',
    user.id,
    `${user.firstName} ${user.lastName} (${user.email})`,
  );
  return { id: user.id, status: user.status };
}

export async function setOrganizationStatus(organizationId: string, status: AccountStatus, actorEmail: string) {
  const organization = await findManagedOrganization(organizationId);
  await organization.update({ status });
  if (status === 'INACTIVE') {
    await User.update({ refreshToken: null }, { where: { organizationId } });
  }
  await logAdminAction(
    actorEmail,
    status === 'ACTIVE' ? 'ORGANIZATION_ACTIVATED' : 'ORGANIZATION_DEACTIVATED',
    'ORGANIZATION',
    organization.id,
    organization.companyName,
  );
  return { id: organization.id, status: organization.status };
}

export async function sendPasswordReset(userId: number, actorEmail: string) {
  const user = await findManagedUser(userId);
  if (getAccessBlock(user)) {
    throw new AdminError('This account is deactivated or scheduled for deletion. Activate it before sending a reset link.', 409);
  }

  const token = await generatePasswordResetToken(user.id);
  try {
    await sendPasswordResetEmail(user.email, user.firstName, token, user.id);
  } catch (err) {
    console.error('Failed to send password reset email:', err);
    throw new AdminError('The reset email could not be sent. Check the email settings on the server.', 502);
  }
  await logAdminAction(actorEmail, 'PASSWORD_RESET_SENT', 'USER', user.id, `${user.firstName} ${user.lastName} (${user.email})`);
  return { email: user.email };
}
