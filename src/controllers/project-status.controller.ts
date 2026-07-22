import { Response, NextFunction } from 'express';
import * as projectStatusService from '../services/project-status.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function getStatuses(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { search, includeArchived } = req.query;
    const statuses = await projectStatusService.getStatuses(req.user!.orgId, {
      search: search as string | undefined,
      includeArchived: includeArchived as string | undefined,
    });
    sendSuccess(res, statuses, 'Statuses fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getStatusOptions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const options = await projectStatusService.getStatusOptions(req.user!.orgId);
    sendSuccess(res, options, 'Status options fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getStatusById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id as string;
    const status = await projectStatusService.getStatusById(req.user!.orgId, id);
    sendSuccess(res, status, 'Status fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Status not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function updateStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id as string;
    const { name, description, color, sortOrder, isDefault, isCompleted } = req.body;
    const status = await projectStatusService.updateStatus(req.user!.orgId, id, req.user!.userId, {
      name,
      description: description !== undefined ? description : undefined,
      color,
      sortOrder,
      isDefault,
      isCompleted,
    });
    sendSuccess(res, status, 'Status updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Status not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Status name already exists') {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}

export async function reorderStatuses(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { statuses } = req.body;
    await projectStatusService.reorderStatuses(req.user!.orgId, statuses);
    sendSuccess(res, null, 'Statuses reordered successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Some statuses not found in your organization') {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}
