import { Response, NextFunction } from 'express';
import * as taskReviewService from '../services/task-review.service';
import { sendSuccess } from '../utils/response';
import { handleTaskServiceError } from '../utils/task-service-error';
import { AuthRequest } from '../types';

export async function submitForReview(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await taskReviewService.submitForReview(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, data, 'Task submitted for review');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function approve(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await taskReviewService.approveTask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      (req.body?.remark as string | undefined)?.trim() || null,
    );
    sendSuccess(res, data, 'Task approved');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function reject(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await taskReviewService.rejectTask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.body.reason as string,
    );
    sendSuccess(res, data, 'Task rejected');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function activity(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await taskReviewService.getTaskActivity(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, data, 'Activity fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}
