import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import * as authService from '../services/auth.service';
import { sendSuccess, sendError } from '../utils/response';
import { User } from '../models/user.model';
import { isAccessBlockedError } from '../utils/account-status';
import { RolePermission } from '../models/role-permission.model';
import { Permission } from '../models/permission.model';
import { AccessLevel } from '../types';
import { OrganizationSetting } from '../models/organization.model';
import { saveImage, removeImage } from '../services/image-upload.service';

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

    if (typeof password !== 'string' || !authService.PASSWORD_RULE.test(password)) {
      sendError(res, authService.PASSWORD_RULE_MESSAGE, 400);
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
    // Never send back the password hash or tokens: only what the profile page shows.
    const { id, name: savedName, email: savedEmail, phoneNumber: savedPhone, avatar, createdAt } = result;
    sendSuccess(res, { id, name: savedName, email: savedEmail, phoneNumber: savedPhone, avatar, createdAt }, 'Profile updated', 200);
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
      // Company records (tax numbers, address) are the Owner's to see; everyone gets the basics.
      include: [
        'role',
        {
          model: OrganizationSetting,
          attributes: ['id', 'companyName', 'logoUrl', 'status', 'timezone', 'dateFormat', 'timeFormat', 'currency'],
        },
      ],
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


export async function forgotPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const email = req.body?.email;
    if (typeof email !== 'string' || !email.trim() || email.length > 255) {
      sendError(res, 'Email is required', 400);
      return;
    }
    await authService.requestPasswordReset(email);
    sendSuccess(res, null, 'If an account exists for that email, a reset link has been sent.', 200);
  } catch (err) {
    next(err);
  }
}

export async function changePassword(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      sendError(res, 'Current and new password are required', 400);
      return;
    }
    const tokens = await authService.changePassword(req.user!.userId, currentPassword, newPassword);
    sendSuccess(res, tokens, 'Password changed successfully', 200);
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (
      message === 'Current password is incorrect' ||
      message.startsWith('Password must be') ||
      message.startsWith('New password must be')
    ) {
      sendError(res, message, 400);
      return;
    }
    if (message === 'User not found') {
      sendError(res, message, 404);
      return;
    }
    next(err);
  }
}

const IMAGE_ERRORS = new Set(['Choose an image to upload', 'The image must be a PNG, JPG or WebP file']);

/** Sets the signed-in person's profile picture; the previous one is deleted. */
export async function uploadAvatar(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await User.findByPk(req.user!.userId, { attributes: ['id', 'avatar'] });
    if (!user) {
      sendError(res, 'User not found', 404);
      return;
    }
    const url = await saveImage('avatars', req.file);
    const previous = user.avatar;
    await user.update({ avatar: url });
    await removeImage(previous);
    sendSuccess(res, { avatar: url }, 'Profile picture updated');
  } catch (err) {
    if (err instanceof Error && IMAGE_ERRORS.has(err.message)) {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

/** Removes the signed-in person's profile picture. */
export async function removeAvatar(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await User.findByPk(req.user!.userId, { attributes: ['id', 'avatar'] });
    if (!user) {
      sendError(res, 'User not found', 404);
      return;
    }
    const previous = user.avatar;
    await user.update({ avatar: null });
    await removeImage(previous);
    sendSuccess(res, { avatar: null }, 'Profile picture removed');
  } catch (err) {
    next(err);
  }
}
