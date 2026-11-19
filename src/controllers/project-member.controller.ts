import { Response, NextFunction } from 'express';
import * as projectMemberService from '../services/project-member.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const projectId = req.params.id as string;
    const members = await projectMemberService.listProjectMembers(req.user!.orgId, projectId, {
      userId: req.user!.userId,
      role: req.user!.role,
    });
    sendSuccess(res, members, 'Project members fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Project not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function add(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const projectId = req.params.id as string;
    const { userId, roleInProject } = req.body;
    const member = await projectMemberService.addProjectMember(
      req.user!.orgId,
      projectId,
      Number(userId),
      roleInProject ?? null,
      { userId: req.user!.userId, role: req.user!.role },
    );
    sendSuccess(res, member, 'Project member added successfully', 201);
  } catch (err) {
    if (err instanceof Error && err.message === 'Project not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'User not found in your organization') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'User is already a member of this project') {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, 'Only the Owner or the manager of this project can change its members', 403);
      return;
    }
    if (err instanceof Error && err.message === 'This person cannot be given a managing role on the project') {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const projectId = req.params.id as string;
    const userId = Number(req.params.userId);
    const result = await projectMemberService.removeProjectMember(req.user!.orgId, projectId, userId, {
      userId: req.user!.userId,
      role: req.user!.role,
    });
    sendSuccess(res, result, 'Project member removed successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Project not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'User is not a member of this project') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, 'Only the Owner or the manager of this project can change its members', 403);
      return;
    }
    next(err);
  }
}