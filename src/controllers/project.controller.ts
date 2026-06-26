import { Response, NextFunction } from 'express';
import * as projectService from '../services/project.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const project = await projectService.createProject(req.user!.role, req.user!.userId, req.body);
    sendSuccess(res, project, 'Project created successfully', 201);
  } catch (err) {
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    if (err instanceof Error && err.message === 'Manager not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search, status, priority } = req.query;
    const result = await projectService.getProjects(req.user!.role, req.user!.userId, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      search: search as string | undefined,
      status: status as string | undefined,
      priority: priority as string | undefined,
    });
    sendSuccess(res, result, 'Projects fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const project = await projectService.getProjectById(req.user!.role, req.user!.userId, req.params.id as string);
    sendSuccess(res, project, 'Project fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Project not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const project = await projectService.updateProject(req.user!.role, req.user!.userId, req.params.id as string, req.body);
    sendSuccess(res, project, 'Project updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Project not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    if (err instanceof Error && err.message === 'Manager not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await projectService.deleteProject(req.user!.role, req.user!.userId, req.params.id as string);
    sendSuccess(res, null, 'Project deleted successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Project not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}
