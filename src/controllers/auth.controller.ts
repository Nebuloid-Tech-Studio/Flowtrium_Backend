import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import * as authService from '../services/auth.service';
import { sendSuccess, sendError } from '../utils/response';
import { User } from '../models/user.model';
import { isAccessBlockedError } from '../utils/account-status';
import { RolePermission } from '../models/role-permission.model';
import { Permission } from '../models/permission.model';
import { AccessLevel } from '../types';

export async function signin(req: Request, res: Response, next: NextFunction): Promise<void> {
  
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      sendError(res, 'Email and password are required', 400);
      return;
    }

    const result = await authService.signin(email, password);
    sendSuccess(res, result, 'Signed in successfully', 200);
  } catch (err) {
    if (isAccessBlockedError(err)) {
      sendError(res, err.message, 403);
      return;
    }

    if (err instanceof Error && err.message.includes('Invalid')) {
      sendError(res, err.message, 401);
      return;
    }
    if (err instanceof Error && err.message.startsWith('Password not set')) {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}

export async function superAdminSignin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { email, password } = req.body;

    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
      sendError(res, 'Email and password are required', 400);
      return;
    }

    const result = await authService.superAdminSignin(email, password);
    sendSuccess(res, result, 'Signed in successfully', 200);
  } catch (err) {
    if (err instanceof Error && err.message === 'Invalid email or password') {
      sendError(res, err.message, 401);
      return;
    }
    if (err instanceof Error && err.message === 'Super Admin is not configured on the server') {
      sendError(res, err.message, 503);
      return;
    }
    next(err);
  }
}

export async function refresh(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      sendError(res, 'Refresh token is required', 400);
      return;
    }

    const result = await authService.refresh(refreshToken);
    sendSuccess(res, result, 'Token refreshed', 200);
  } catch (err) {
    if (err instanceof Error && (err.message.includes('Invalid') || err.message.includes('revoked'))) {
      sendError(res, err.message, 401);
      return;
    }
    next(err);
  }
}

export async function logout(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      sendError(res, 'User not found', 401);
      return;
    }

    await authService.logout(userId);
    sendSuccess(res, null, 'Logged out successfully', 200);
  } catch (err) {
    next(err);
  }
}

export async function setPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { token, password, userId } = req.body;

    if (!token || !password || !userId) {
      sendError(res, 'Token, password, and userId are required', 400);
      return;
    }

    if (password.length < 8) {
      sendError(res, 'Password must be at least 8 characters', 400);
      return;
    }

    const result = await authService.setPassword(token, password, userId);
    sendSuccess(res, result, 'Password set successfully. You can now login.', 200);
  } catch (err) {
    if (isAccessBlockedError(err)) {
      sendError(res, err.message, 403);
      return;
    }

    if (err instanceof Error && (err.message.includes('Invalid') || err.message.includes('expired') || err.message === 'User not found')) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

export async function updateProfile(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;
    const { name, email, phoneNumber } = req.body;

    if (!userId) {
      sendError(res, 'User not found', 401);
      return;
    }

    const result = await authService.updateProfile(userId, { name, email, phoneNumber });
    sendSuccess(res, result, 'Profile updated', 200);
  } catch (err) {
    if (err instanceof Error && err.message.includes('already registered')) {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}

export async function getCurrentUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      sendError(res, 'User not authenticated', 401);
      return;
    }

    const user = await User.findByPk(userId, {
      attributes: { exclude: ['password', 'refreshToken', 'passwordResetToken', 'tokenExpiresAt'] },
      include: ['role', 'organization'],
    });

    if (!user) {
      sendError(res, 'User not found', 404);
      return;
    }

    // What this person's role may open, so menus can follow the same rules the server enforces.
    const rolePermissions = await RolePermission.findAll({
      where: { roleId: user.roleId },
      include: [{ model: Permission, attributes: ['key'] }],
      attributes: ['accessLevel'],
    });
    const permissions = rolePermissions
      .filter((rp) => rp.accessLevel !== AccessLevel.NONE)
      .map((rp) => rp.permission.key);

    sendSuccess(res, { ...user.toJSON(), permissions }, 'User retrieved successfully', 200);
  } catch (err) {
    next(err);
  }
}
