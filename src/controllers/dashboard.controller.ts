import { Response, NextFunction } from 'express';
import * as dashboardService from '../services/dashboard.service';
import { sendSuccess } from '../utils/response';
import { AuthRequest } from '../types';

export async function summary(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await dashboardService.getSummary();
    sendSuccess(res, data, 'Dashboard summary fetched successfully');
  } catch (err) {
    next(err);
  }
}
