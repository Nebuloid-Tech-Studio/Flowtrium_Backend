import { Response, NextFunction } from 'express';
import * as userService from '../services/user.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function getUsers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search } = req.query;
    const result = await userService.getUsers(req.user!.role, req.user!.userId, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      search: search as string | undefined,
    });
    sendSuccess(res, result, 'Users fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getUserById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    const user = await userService.getUserById(req.user!.role, req.user!.userId, id);
    sendSuccess(res, user, 'User fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}
