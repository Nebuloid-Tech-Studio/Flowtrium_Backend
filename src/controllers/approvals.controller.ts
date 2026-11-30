import { Response, NextFunction } from 'express';
import * as approvalsService from '../services/approvals.service';
import { cachedReviewObligations, taskReviewPage } from '../services/approval-obligations';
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

/** What this viewer must decide now: counts only, for the sidebar and the Approvals page's section headings. */
export async function obligations(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await cachedReviewObligations(req.user!.role, req.user!.userId, req.user!.orgId);
    sendSuccess(res, {
      today: result.today,
      total: result.total,
      taskReviews: result.taskReviews,
      designApprovals: result.designApprovals,
      byProject: result.byProject,
      subtasksWaitingByParent: result.subtasksWaitingByParent,
    }, 'Review obligations fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

/** The task reviews this viewer may decide, one page at a time, most urgent first. */
export async function taskReviews(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 10));
    const result = await taskReviewPage(req.user!.role, req.user!.userId, req.user!.orgId, page, limit);
    sendSuccess(res, result, 'Task reviews fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}
