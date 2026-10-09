import { Request, Response, NextFunction } from 'express';
import * as adminService from '../services/admin.service';
import { sendSuccess } from '../utils/response';

export async function getOrganizations(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    sendSuccess(res, await adminService.listOrganizations(), 'Organizations retrieved');
  } catch (err) {
    next(err);
  }
}

export async function getUsers(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    sendSuccess(res, await adminService.listUsers(), 'Users retrieved');
  } catch (err) {
    next(err);
  }
}
