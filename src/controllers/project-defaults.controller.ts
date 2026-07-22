import { Response, NextFunction } from 'express';
import * as projectDefaultsService from '../services/project-defaults.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function getDefaults(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const defaults = await projectDefaultsService.getDefaults(req.user!.orgId);
    sendSuccess(res, defaults, 'Project defaults fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Project defaults not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function updateDefaults(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const {
      defaultPriority,
      defaultProjectManagerId,
      defaultDepartmentId,
      defaultVisibility,
      allowMemberInvite,
      allowFileSharing,
      autoAssignProjectManager,
      inheritApprovalWorkflow,
      inheritWorkingSchedule,
      inheritProjectStatuses,
    } = req.body;

    const defaults = await projectDefaultsService.updateDefaults(req.user!.orgId, req.user!.userId, {
      defaultPriority,
      defaultProjectManagerId,
      defaultDepartmentId,
      defaultVisibility,
      allowMemberInvite,
      allowFileSharing,
      autoAssignProjectManager,
      inheritApprovalWorkflow,
      inheritWorkingSchedule,
      inheritProjectStatuses,
    });

    sendSuccess(res, defaults, 'Project defaults updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Project defaults not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}
