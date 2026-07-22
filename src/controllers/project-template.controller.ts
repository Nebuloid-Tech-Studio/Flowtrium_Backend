import { Response, NextFunction } from 'express';
import * as projectTemplateService from '../services/project-template.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function getTemplates(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search, category, status } = req.query;
    const result = await projectTemplateService.getTemplates(req.user!.orgId, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      search: search as string | undefined,
      category: category as string | undefined,
      status: status as string | undefined,
    });
    sendSuccess(res, result, 'Templates fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getTemplateById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id as string;
    const template = await projectTemplateService.getTemplateById(req.user!.orgId, id);
    sendSuccess(res, template, 'Template fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Template not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function getTemplateOptions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const options = await projectTemplateService.getTemplateOptions(req.user!.orgId);
    sendSuccess(res, options, 'Template options fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function createTemplate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { name, description, category, defaultDepartmentId, defaultStatus, tasks } = req.body;
    const template = await projectTemplateService.createTemplate(req.user!.orgId, req.user!.userId, {
      name,
      description,
      category,
      defaultDepartmentId: defaultDepartmentId ?? null,
      defaultStatus,
      tasks,
    });
    sendSuccess(res, template, 'Template created successfully', 201);
  } catch (err) {
    if (err instanceof Error && err.message === 'Template with this name already exists in your organization') {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && err.message === 'Department not found in your organization') {
      sendError(res, err.message, 422);
      return;
    }
    if (err instanceof Error && err.message === 'Some roles not found in your organization') {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function updateTemplate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id as string;
    const { name, description, category, defaultDepartmentId, defaultStatus, tasks } = req.body;
    const template = await projectTemplateService.updateTemplate(req.user!.orgId, id, req.user!.userId, {
      name,
      description: description !== undefined ? description : undefined,
      category,
      defaultDepartmentId: defaultDepartmentId !== undefined ? defaultDepartmentId : undefined,
      defaultStatus,
      tasks,
    });
    sendSuccess(res, template, 'Template updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Template not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Template with this name already exists in your organization') {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && err.message === 'Department not found in your organization') {
      sendError(res, err.message, 422);
      return;
    }
    if (err instanceof Error && err.message === 'Some roles not found in your organization') {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function deleteTemplate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id as string;
    await projectTemplateService.deleteTemplate(req.user!.orgId, id);
    sendSuccess(res, null, 'Template deleted successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Template not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}
