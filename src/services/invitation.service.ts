import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { Transaction } from 'sequelize';
import sequelize from '../config/database';
import { Invitation } from '../models/invitation.model';
import { OrganizationSetting } from '../models/organization.model';
import { Role } from '../models/role.model';
import { User } from '../models/user.model';
import { JwtPayload, TokenResponse } from '../types';
import { issueTokens } from './auth.service';
import { sendInvitationEmail } from './email.service';
import { generateEmployeeCode } from './user.service';

const INVITE_VALID_DAYS = 7;
const SALT_ROUNDS = 12;

export type InvitableRole = 'Manager' | 'Employee';

/** Owners can invite Managers and Employees; Managers can invite Employees only. */
const INVITABLE_ROLES: Record<string, InvitableRole[]> = {
  OWNER: ['Manager', 'Employee'],
  MANAGER: ['Employee'],
};

export class InvitationError extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
  }
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function newToken(): { token: string; tokenHash: string; expiresAt: Date } {
  const token = crypto.randomBytes(32).toString('hex');
  return {
    token,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + INVITE_VALID_DAYS * 24 * 60 * 60 * 1000),
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

async function findUserByEmail(email: string): Promise<User | null> {
  return User.findOne({ where: sequelize.where(sequelize.fn('LOWER', sequelize.col('email')), normalizeEmail(email)) });
}

function assertCanManage(inviter: JwtPayload, roleName: string): void {
  if (!(INVITABLE_ROLES[inviter.role] ?? []).includes(roleName as InvitableRole)) {
    throw new InvitationError(`You don't have permission to invite a ${roleName}`, 403);
  }
}

async function deliver(invitation: Invitation, token: string, inviterUserId: number): Promise<void> {
  const [organization, inviter] = await Promise.all([
    OrganizationSetting.findByPk(invitation.organizationId, { attributes: ['companyName'] }),
    User.findByPk(inviterUserId, { attributes: ['firstName', 'lastName'] }),
  ]);
  const roleName = invitation.role?.name ?? (await Role.findByPk(invitation.roleId))?.name ?? 'member';
  await sendInvitationEmail(
    invitation.email,
    organization?.companyName ?? 'your organization',
    roleName,
    inviter ? `${inviter.firstName} ${inviter.lastName}` : 'A teammate',
    token,
  );
}

function toPublic(invitation: Invitation) {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role?.name ?? null,
    invitedBy: invitation.inviter ? `${invitation.inviter.firstName} ${invitation.inviter.lastName}` : null,
    expiresAt: invitation.expiresAt,
    expired: invitation.expiresAt.getTime() < Date.now(),
    createdAt: invitation.createdAt,
  };
}

export async function createInvitation(inviter: JwtPayload, emailInput: string, roleName: InvitableRole) {
  assertCanManage(inviter, roleName);
  const email = normalizeEmail(emailInput);

  if (await findUserByEmail(email)) {
    throw new InvitationError('This email already has a Flowtrium account', 409);
  }
  const pending = await Invitation.findOne({
    where: { organizationId: inviter.orgId, email, status: 'PENDING' },
  });
  if (pending) {
    throw new InvitationError('An invitation is already pending for this email. Use Resend instead.', 409);
  }

  const role = await Role.findOne({ where: { name: roleName, isSystem: true, organizationId: null } });
  if (!role) {
    throw new InvitationError(`${roleName} role not found`, 500);
  }

  const { token, tokenHash, expiresAt } = newToken();
  const invitation = await Invitation.create({
    organizationId: inviter.orgId,
    email,
    roleId: role.id,
    invitedBy: inviter.userId,
    tokenHash,
    expiresAt,
  });

  try {
    await deliver(invitation, token, inviter.userId);
  } catch (err) {
    // An invite nobody received is useless and would block a retry, so it is removed.
    await invitation.destroy();
    console.error('Failed to send invitation email:', err);
    throw new InvitationError('The invitation email could not be sent. Please try again later.', 502);
  }

  const created = await Invitation.findByPk(invitation.id, {
    include: [
      { model: Role, attributes: ['name'] },
      { model: User, as: 'inviter', attributes: ['firstName', 'lastName'] },
    ],
  });
  return toPublic(created!);
}

export async function listPendingInvitations(organizationId: string, viewerRole: string) {
  const invitations = await Invitation.findAll({
    where: { organizationId, status: 'PENDING' },
    include: [
      // Managers only see the invitations they could have sent themselves.
      { model: Role, attributes: ['name'], where: { name: INVITABLE_ROLES[viewerRole] ?? [] } },
      { model: User, as: 'inviter', attributes: ['firstName', 'lastName'] },
    ],
    order: [['createdAt', 'DESC']],
  });
  return invitations.map(toPublic);
}


async function findManagedInvitation(inviter: JwtPayload, invitationId: string): Promise<Invitation> {
  const invitation = await Invitation.findOne({
    where: { id: invitationId, organizationId: inviter.orgId, status: 'PENDING' },
    include: [{ model: Role, attributes: ['name'] }],
  });
  if (!invitation) {
    throw new InvitationError('Invitation not found', 404);
  }
  assertCanManage(inviter, invitation.role.name);
  return invitation;
}

export async function resendInvitation(inviter: JwtPayload, invitationId: string) {
  const invitation = await findManagedInvitation(inviter, invitationId);
  const { token, tokenHash, expiresAt } = newToken();
  // Rotating the token invalidates the previously emailed link.
  await invitation.update({ tokenHash, expiresAt });

  try {
    await deliver(invitation, token, inviter.userId);
  } catch (err) {
    console.error('Failed to resend invitation email:', err);
    throw new InvitationError('The invitation email could not be sent. Please try again later.', 502);
  }
  return { id: invitation.id, expiresAt };
}

export async function cancelInvitation(inviter: JwtPayload, invitationId: string) {
  const invitation = await findManagedInvitation(inviter, invitationId);
  await invitation.update({ status: 'CANCELLED' });
  return { id: invitation.id };
}

/** Loads a usable invitation by its emailed token, or explains why it can't be used. */
async function findUsableInvitation(token: string, transaction?: Transaction) {
  const invitation = await Invitation.findOne({
    where: { tokenHash: hashToken(token) },
    include: [
      { model: Role, attributes: ['name'] },
      { model: OrganizationSetting, attributes: ['companyName', 'status', 'deletionScheduledFor'] },
    ],
    transaction,
  });

  if (!invitation || invitation.status === 'CANCELLED') {
    throw new InvitationError('This invitation link is invalid or has been cancelled.', 404);
  }
  if (invitation.status === 'ACCEPTED') {
    throw new InvitationError('This invitation has already been used. Please sign in.', 409);
  }
  if (invitation.expiresAt.getTime() < Date.now()) {
    throw new InvitationError('This invitation has expired. Ask for a new one.', 410);
  }
  if (invitation.organization.status === 'INACTIVE' || invitation.organization.deletionScheduledFor) {
    throw new InvitationError('This organization is not accepting new members right now.', 403);
  }
  return invitation;
}

export async function getInvitationDetails(token: string) {
  const invitation = await findUsableInvitation(token);
  return {
    email: invitation.email,
    organizationName: invitation.organization.companyName,
    role: invitation.role.name,
  };
}

export async function acceptInvitation(data: {
  token: string;
  firstName: string;
  lastName: string;
  phoneNumber: string;
  password: string;
}): Promise<TokenResponse> {
  const hashedPassword = await bcrypt.hash(data.password, SALT_ROUNDS);

  const user = await sequelize.transaction(async (transaction) => {
    const invitation = await findUsableInvitation(data.token, transaction);

    if (await findUserByEmail(invitation.email)) {
      throw new InvitationError('This email already has a Flowtrium account. Please sign in.', 409);
    }
    if (await User.findOne({ where: { phoneNumber: data.phoneNumber }, transaction })) {
      throw new InvitationError('This phone number is already registered', 409);
    }

    // Claiming the invite first means a second, simultaneous accept finds it no longer pending.
    const [claimed] = await Invitation.update(
      { status: 'ACCEPTED', acceptedAt: new Date() },
      { where: { id: invitation.id, status: 'PENDING' }, transaction },
    );
    if (claimed === 0) {
      throw new InvitationError('This invitation has already been used. Please sign in.', 409);
    }

    const firstName = data.firstName.trim();
    const lastName = data.lastName.trim();
    return User.create(
      {
        firstName,
        lastName,
        name: `${firstName} ${lastName}`.trim(),
        email: invitation.email,
        phoneNumber: data.phoneNumber,
        password: hashedPassword,
        organizationId: invitation.organizationId,
        roleId: invitation.roleId,
        employeeCode: await generateEmployeeCode(invitation.organizationId),
        createdBy: invitation.invitedBy,
        status: 'ACTIVE',
      },
      { transaction },
    );
  });

  const role = await Role.findByPk(user.roleId, { attributes: ['name'] });
  return issueTokens(user, (role?.name ?? '').toUpperCase());
}
