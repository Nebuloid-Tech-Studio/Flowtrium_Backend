import { Response, NextFunction } from 'express';
import * as milestoneService from '../services/project-milestone.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

function actorOf(req: AuthRequest): milestoneService.MilestoneActor {
  return { userId: req.user!.userId, role: req.user!.role };
}

const NOT_FOUND = ['Project not found', 'Milestone not found'];

function handle(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof Error && NOT_FOUND.includes(err.message)) {
    sendError(res, err.message, 404);
    return;
  }
  if (err instanceof Error && err.message === 'Forbidden') {
    sendError(res, 'Only the Owner or the project manager can change milestones', 403);
    return;
  }
  next(err);
}

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const milestones = await milestoneService.listMilestones(req.user!.orgId, req.params.id as string, {
      userId: req.user!.userId,
      role: req.user!.role,
    });
    sendSuccess(res, milestones, 'Milestones fetched successfully');
  } catch (err) {
    handle(err, res, next);
  }
}

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const milestone = await milestoneService.createMilestone(
      req.user!.orgId,
      req.params.id as string,
      actorOf(req),
      req.body,
    );
    sendSuccess(res, milestone, 'Milestone added', 201);
  } catch (err) {
    handle(err, res, next);
  }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const milestone = await milestoneService.updateMilestone(
      req.user!.orgId,
      req.params.id as string,
      req.params.milestoneId as string,
      actorOf(req),
      req.body,
    );
    sendSuccess(res, milestone, 'Milestone updated');
  } catch (err) {
    handle(err, res, next);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await milestoneService.removeMilestone(
      req.user!.orgId,
      req.params.id as string,
      req.params.milestoneId as string,
      actorOf(req),
    );
    sendSuccess(res, null, 'Milestone removed');
  } catch (err) {
    handle(err, res, next);
  }
}
