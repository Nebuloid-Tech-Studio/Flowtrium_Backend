import { Response, NextFunction } from 'express';
import * as dashboardService from '../services/dashboard.service';
import { sendSuccess } from '../utils/response';
import { AuthRequest } from '../types';

export async function getDashboard(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await dashboardService.getDashboard(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
    );
    sendSuccess(res, data, 'Dashboard fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function summary(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await dashboardService.getSummary(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
    );
    sendSuccess(res, data, 'Dashboard summary fetched successfully');
  } catch (err) {
    next(err);
  }
}