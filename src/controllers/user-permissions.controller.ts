import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import * as service from '../services/user-permissions.service';

function handleError(error: unknown, res: Response, next: NextFunction) {
  const message = error instanceof Error ? error.message : '';
  if (message === 'User not found' || message === 'Role not found') return sendError(res, message, 404);
  if (message === 'Invalid permission IDs') return sendError(res, message, 422);
  if (message.startsWith('User role changed.')) return sendError(res, message, 409);
  next(error);
}

export async function get(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getUserPermissions(req.user!.orgId, Number(req.params.id)), 'User permissions loaded');
  } catch (error) { handleError(error, res, next); }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    await service.updateUserPermissions(req.user!.orgId, Number(req.params.id), req.body.roleId, req.body.permissions);
    sendSuccess(res, null, 'User permissions saved');
  } catch (error) { handleError(error, res, next); }
}
