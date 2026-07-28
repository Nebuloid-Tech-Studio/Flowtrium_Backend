import { Request, Response, NextFunction } from 'express';
import * as authService from '../services/auth.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { Department } from '../models/department.model';

export async function signup(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { firstName, lastName, phoneNumber, email, password, companyName, businessAddress } = req.body;
    const tokens = await authService.signup(firstName, lastName, phoneNumber, email, password, companyName, businessAddress);
    sendSuccess(res, tokens, 'Organization created successfully', 201);
  } catch (err) {
    if (err instanceof Error && (err.message === 'Email already registered' || err.message === 'Phone number already registered')) {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}

export async function signin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { email, password } = req.body;
    const tokens = await authService.signin(email, password);
    sendSuccess(res, tokens, 'Signed in successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Invalid email or password') {
      sendError(res, err.message, 401);
      return;
    }
    next(err);
  }
}

export async function refresh(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { refreshToken } = req.body;
    const tokens = await authService.refresh(refreshToken);
    sendSuccess(res, tokens, 'Tokens refreshed successfully');
  } catch (err) {
    if (err instanceof Error && (err.message === 'Invalid or expired refresh token' || err.message === 'Refresh token revoked')) {
      sendError(res, err.message, 401);
      return;
    }
    next(err);
  }
}

export async function logout(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await authService.logout(req.user!.userId);
    sendSuccess(res, null, 'Logged out successfully');
  } catch (err) {
    next(err);
  }
}

export async function me(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await User.findByPk(req.user!.userId, {
      attributes: { exclude: ['password', 'refreshToken'] },
      include: [
        { model: Role, attributes: ['id', 'name', 'description'] },
        { model: Department, attributes: ['id', 'name'] },
      ],
    });
    sendSuccess(res, user, 'Profile fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function updateProfile(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { name, email, phoneNumber } = req.body;
    const user = await authService.updateProfile(req.user!.userId, { name, email, phoneNumber });
    const { password, refreshToken, ...safeUser } = user.toJSON();
    sendSuccess(res, safeUser, 'Profile updated successfully');
  } catch (err) {
    if (err instanceof Error && (err.message === 'Email already registered' || err.message === 'Phone number already registered')) {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}
