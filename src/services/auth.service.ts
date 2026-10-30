import { Op, Transaction } from 'sequelize';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import sequelize from '../config/database';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { RolePermission } from '../models/role-permission.model';
import { generateAccessToken, generateRefreshToken, verifyRefreshToken } from '../utils/jwt';
import { syncSuperAdmin } from '../bootstrap';
import { ClosureScope, JwtPayload, TokenResponse, Role as RoleEnum } from '../types';
import { OrganizationSetting } from '../models/organization.model';
import { getAccessBlock, getClosureScope } from '../utils/account-status';
import { sendPasswordResetEmail } from './email.service';
import { recordActivity } from './activity-event.service';


const SALT_ROUNDS = 12;
const TOKEN_EXPIRY_HOURS = 24;

function sha256(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function tokensMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

export async function getRoleName(user: User): Promise<string> {
  const role = await Role.findByPk(user.roleId, { attributes: ['name', 'isSystem', 'organizationId'] });
  if (!role) {
    throw new Error('Role not found');
  }

  const roleName = role.name.toUpperCase();
  if (roleName === RoleEnum.SUPER_ADMIN) {
    const isRealSuperAdmin = role.isSystem && role.organizationId === null && isSuperAdminLogin(user.email);
    if (!isRealSuperAdmin) {
      throw new Error('Invalid account role');
    }
    return roleName;
  }

  // Only the built-in Owner and Manager roles carry management access. Every other role
  // (Employee, Freelancer, an organization's own roles) works at Employee level; what each
  // one may open is decided by that role's permissions.
  const isBuiltIn = role.isSystem && role.organizationId === null;
  if (isBuiltIn && (roleName === RoleEnum.OWNER || roleName === RoleEnum.MANAGER)) {
    return roleName;
  }
  return RoleEnum.EMPLOYEE;
}


// NEW: Set password with token (for advanced flow)
export async function setPassword(token: string, password: string, userId: number): Promise<TokenResponse> {
  const user = await User.findByPk(userId, { include: [{ model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] }] });
  
  if (!user) {
    throw new Error('User not found');
  }

  if (!user.passwordResetToken || !tokensMatch(user.passwordResetToken, sha256(token))) {
    throw new Error('Invalid or expired token');
  }

  if (user.tokenExpiresAt && new Date() > user.tokenExpiresAt) {
    throw new Error('Token has expired');
  }

  const blocked = getAccessBlock(user);
  if (blocked) {
    throw new Error(blocked);
  }

  const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

  await user.update({
    password: hashedPassword,
    passwordResetToken: null,
    tokenExpiresAt: null,
  });

  const roleName = await getRoleName(user);


  const payload: JwtPayload = {
    userId: user.id,
    email: user.email,
    role: roleName as RoleEnum,
    orgId: user.organizationId,
  };

  const accessToken = generateAccessToken(payload);
  const refreshToken = generateRefreshToken(payload);

  await user.update({ refreshToken });

  return { accessToken, refreshToken };
}

// NEW: Generate password reset token
export async function generatePasswordResetToken(userId: number): Promise<string> {
  const user = await User.findByPk(userId);
  
  if (!user) {
    throw new Error('User not found');
  }

  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);

  // Only the hash is stored, so a database leak does not expose usable setup links.
  await user.update({
    passwordResetToken: sha256(token),
    tokenExpiresAt: expiresAt,
  });

  return token;
}

function isSuperAdminLogin(email: string): boolean {
  const superAdminEmail = process.env.SUPERADMIN_EMAIL?.trim();
  return !!superAdminEmail && email.trim().toLowerCase() === superAdminEmail.toLowerCase();
}

function matchesSuperAdminPassword(password: string): boolean {
  const expected = process.env.SUPERADMIN_PASSWORD;
  if (!expected) return false;
  // Hash both sides so the comparison is constant-time regardless of length.
  return tokensMatch(sha256(password), sha256(expected));
}

export async function issueTokens(user: User, roleName: string): Promise<TokenResponse> {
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

export interface ClosureLoginResponse {
  closure: ClosureScope;
  accessToken: string;
}

export async function signin(email: string, password: string): Promise<TokenResponse | ClosureLoginResponse> {
  // Emails are compared case-insensitively: Tom@Gmail.com and tom@gmail.com are the same person.
  const user = await User.findOne({
    where: sequelize.where(sequelize.fn('LOWER', sequelize.col('User.email')), email.trim().toLowerCase()),
    include: [{ model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] }],
  });

  if (!user) {
    throw new Error('Invalid email or password');
  }

  const roleName = await getRoleName(user);


  // Super Admin signs in only through the Super Admin panel, using the .env credentials.
  if (roleName === RoleEnum.SUPER_ADMIN || isSuperAdminLogin(email)) {
    throw new Error('Invalid email or password');
  }
  if (!user.password) {
    throw new Error('Password not set. Please use the password setup link sent to your email.');
  }

  if (!(await bcrypt.compare(password, user.password))) {
    throw new Error('Invalid email or password');
  }

  // Checked after the password so the account's status is only revealed to its owner.
  const blocked = getAccessBlock(user);
  if (blocked) {
    const closure = getClosureScope(user, roleName);
    if (!closure) {
      throw new Error(blocked);
    }
    // Short-lived, no refresh token: only the account-closure endpoints accept it.
    const accessToken = generateAccessToken({
      userId: user.id,
      email: user.email,
      role: roleName as RoleEnum,
      orgId: user.organizationId,
      scope: 'closure',
    });
    return { closure, accessToken };
  }

  void recordActivity({ organizationId: user.organizationId, userId: user.id, action: 'SIGNED_IN', subject: user.name });
  return issueTokens(user, roleName);
}

export async function superAdminSignin(email: string, password: string): Promise<TokenResponse> {
  if (!isSuperAdminLogin(email) || !matchesSuperAdminPassword(password)) {
    throw new Error('Invalid email or password');
  }

  // Keeps the backing user row aligned with .env, creating it if it does not exist yet.
  await syncSuperAdmin();

  const user = await User.findOne({ where: { email: process.env.SUPERADMIN_EMAIL!.trim() } });
  if (!user) {
    throw new Error('Super Admin is not configured on the server');
  }

  const roleName = await getRoleName(user);

  if (roleName !== RoleEnum.SUPER_ADMIN) {
    throw new Error('Super Admin is not configured on the server');
  }

  return issueTokens(user, roleName);
}

export async function refresh(token: string): Promise<TokenResponse> {
  let payload: JwtPayload;
  try {
    payload = verifyRefreshToken(token);
  } catch {
    throw new Error('Invalid or expired refresh token');
  }

    const user = await User.findByPk(payload.userId, {
    include: [{ model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] }],
  });
  if (!user || user.refreshToken !== token || getAccessBlock(user)) {

    throw new Error('Refresh token revoked');
  }

  const roleName = await getRoleName(user);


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

export const PASSWORD_RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/;
export const PASSWORD_RULE_MESSAGE = 'Password must be 8-128 characters with uppercase, lowercase, and a number';
const RESET_RESEND_WAIT_MS = 2 * 60 * 1000;


export async function requestPasswordReset(email: string): Promise<void> {
  if (isSuperAdminLogin(email)) {
    return;
  }
  const user = await User.findOne({
    where: sequelize.where(sequelize.fn('LOWER', sequelize.col('User.email')), email.trim().toLowerCase()),
    include: [{ model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] }],
  });
  if (!user || getAccessBlock(user)) {
    return;
  }

  // A link was sent moments ago: asking again would only invalidate it and send another email.
  const lastSentAt = user.passwordResetToken && user.tokenExpiresAt
    ? user.tokenExpiresAt.getTime() - TOKEN_EXPIRY_HOURS * 60 * 60 * 1000
    : 0;
  if (Date.now() - lastSentAt < RESET_RESEND_WAIT_MS) {
    return;
  }

  const token = await generatePasswordResetToken(user.id);
  // Sent in the background, so the answer takes the same time whether or not the account exists.
  void sendPasswordResetEmail(user.email, user.firstName, token, user.id).catch((err) => {
    console.error('Failed to send password reset email:', err);
  });
}

export async function changePassword(
  userId: number,
  currentPassword: string,
  newPassword: string,
): Promise<TokenResponse> {
  const user = await User.findByPk(userId);
  if (!user || !user.password) {
    throw new Error('User not found');
  }
  if (!(await bcrypt.compare(currentPassword, user.password))) {
    throw new Error('Current password is incorrect');
  }
  if (!PASSWORD_RULE.test(newPassword)) {
    throw new Error(PASSWORD_RULE_MESSAGE);
  }
  if (await bcrypt.compare(newPassword, user.password)) {
    throw new Error('New password must be different from the current one');
  }

  await user.update({
    password: await bcrypt.hash(newPassword, SALT_ROUNDS),
    passwordResetToken: null,
    tokenExpiresAt: null,
  });

  return issueTokens(user, await getRoleName(user));
}
