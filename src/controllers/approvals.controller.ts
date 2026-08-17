import { Response, NextFunction } from 'express';
import * as approvalsService from '../services/approvals.service';
import { sendSuccess } from '../utils/response';
import { handleTaskServiceError } from '../utils/task-service-error';
import { AuthRequest } from '../types';

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await approvalsService.listApprovals(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.query as unknown as approvalsService.ApprovalsQuery,
    );
    sendSuccess(res, data, 'Approvals fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}