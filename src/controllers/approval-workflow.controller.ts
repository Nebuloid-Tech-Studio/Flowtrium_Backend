import { Response, NextFunction } from 'express';
import * as approvalWorkflowService from '../services/approval-workflow.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function getWorkflow(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const workflow = await approvalWorkflowService.getWorkflow(req.user!.orgId);
    sendSuccess(res, workflow, 'Workflow configuration fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Workflow configuration not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function updateWorkflow(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const {
      approvalRequiredBeforeCompletion,
      multiLevelApproval,
      managerApprovalRequired,
      ownerApprovalRequired,
      autoNotifyManager,
      autoNotifyAdmin,
    } = req.body;

    const workflow = await approvalWorkflowService.updateWorkflow(req.user!.orgId, req.user!.userId, {
      approvalRequiredBeforeCompletion,
      multiLevelApproval,
      managerApprovalRequired,
      ownerApprovalRequired,
      autoNotifyManager,
      autoNotifyAdmin,
    });

    sendSuccess(res, workflow, 'Workflow configuration updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Workflow configuration not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}
