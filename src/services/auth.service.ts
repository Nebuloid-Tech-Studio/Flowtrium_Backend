import { Op } from 'sequelize';
import bcrypt from 'bcryptjs';
import { User } from '../models/user.model';
import { OrganizationSetting } from '../models/organization.model';
import { generateAccessToken, generateRefreshToken, verifyRefreshToken } from '../utils/jwt';
import { JwtPayload, TokenResponse } from '../types';

const SALT_ROUNDS = 12;

async function getOrgId(): Promise<string> {
  const org = await OrganizationSetting.findOne({ attributes: ['id'] });
  if (!org) {
    throw new Error('Organization not configured');
  }
  return org.id;
}

export async function signup(name: string, phoneNumber: string, email: string, password: string): Promise<TokenResponse> {
  const existingEmail = await User.findOne({ where: { email } });
  if (existingEmail) {
    throw new Error('Email already registered');
  }

  const existingPhone = await User.findOne({ where: { phoneNumber } });
  if (existingPhone) {
    throw new Error('Phone number already registered');
  }

  const hashed = await bcrypt.hash(password, SALT_ROUNDS);
  const user = await User.create({ name, phoneNumber, email, password: hashed, role: 'EMPLOYEE' });

  const orgId = await getOrgId();
  const payload: JwtPayload = { userId: user.id, email: user.email, role: user.role, orgId };
  const accessToken = generateAccessToken(payload);
  const refreshToken = generateRefreshToken(payload);

  await user.update({ refreshToken });

  return { accessToken, refreshToken };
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

  const orgId = await getOrgId();
  const payload: JwtPayload = { userId: user.id, email: user.email, role: user.role, orgId };
  const accessToken = generateAccessToken(payload);
  const refreshToken = generateRefreshToken(payload);

  await user.update({ refreshToken });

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

  const orgId = await getOrgId();
  const newPayload: JwtPayload = { userId: user.id, email: user.email, role: user.role, orgId };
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
