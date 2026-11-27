import { Response, NextFunction } from 'express';
import * as projectService from '../services/project.service';
import { projectSummary } from '../services/project-summary.service';
import { PROJECT_ALREADY_COMPLETED, ProjectCompletionBlockedError } from '../services/project-completion';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const project = await projectService.createProject(req.user!.role, req.user!.userId, req.user!.orgId, req.body);
    sendSuccess(res, project, 'Project created successfully', 201);
  } catch (err) {
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    if (err instanceof Error && (err.message === 'Manager not found in your organization' || err.message === 'Manager not found')) {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Department not found in your organization') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Template not found in your organization') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && (err.message === 'No default project manager configured. Please specify a manager.' || err.message === 'End date must be on or after start date')) {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function getCreateData(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await projectService.getCreateProjectData(req.user!.orgId, {
      userId: req.user!.userId,
      role: req.user!.role,
    });
    sendSuccess(res, data, 'Create project data fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search, status, statusId, priority, projectType, visibility, approvalState, departmentId, archived, sort, order } = req.query;
    const result = await projectService.getProjects(req.user!.role, req.user!.userId, req.user!.orgId, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      search: search as string | undefined,
      status: status as string | undefined,
      statusId: statusId as string | undefined,
      priority: priority as string | undefined,
      projectType: projectType as string | undefined,
      visibility: visibility as string | undefined,
      approvalState: approvalState as string | undefined,
      departmentId: departmentId ? Number(departmentId) : undefined,
      archived: archived === 'true' ? true : archived === 'false' ? false : undefined,
      sort: sort as string | undefined,
      order: order as 'ASC' | 'DESC' | undefined,
    });
    sendSuccess(res, result, 'Projects fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function summary(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const counts = await projectSummary(req.user!.role, req.user!.userId, req.user!.orgId, projectService.staffProjectIds);
    sendSuccess(res, counts, 'Project summary fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const project = await projectService.getProjectById(req.user!.role, req.user!.userId, req.user!.orgId, req.params.id as string);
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
    const project = await projectService.updateProject(req.user!.role, req.user!.userId, req.user!.orgId, req.params.id as string, req.body);
    sendSuccess(res, project, 'Project updated successfully');
  } catch (err) {
    if (err instanceof ProjectCompletionBlockedError) {
      res.status(409).json({ success: false, code: err.code, message: err.message, blockers: err.blockers });
      return;
    }
    if (err instanceof Error && err.message === PROJECT_ALREADY_COMPLETED) {
      sendError(res, err.message, 409);
      return;
    }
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
    await projectService.deleteProject(req.user!.role, req.user!.userId, req.user!.orgId, req.params.id as string);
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
