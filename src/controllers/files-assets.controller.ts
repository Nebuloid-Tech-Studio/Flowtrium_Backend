import { Response, NextFunction } from 'express';
import * as filesAssetsService from '../services/files-assets.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';
import { TaskAuthorizationService } from '../services/task-authorization.service';

const taskAuthorization = new TaskAuthorizationService();

// People see files only where they can see the tasks; the Owner sees every project.
async function projectScope(req: AuthRequest): Promise<filesAssetsService.ProjectScope> {
  const { role, userId, orgId } = req.user!;
  const projectIds = await taskAuthorization.resolveGlobalAccess(role, userId, orgId);
  return projectIds === null ? null : { projectIds, userId };
}

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search, type, projectId, sortBy, sortOrder, status } = req.query;

    const result = await filesAssetsService.listFilesAssets(
      req.user!.orgId,
      {
        page: page ? Number(page) : undefined,
        limit: limit ? Number(limit) : undefined,
        search: search as string | undefined,
        type: (type as filesAssetsService.FileCategory | 'all') || undefined,
        projectId: projectId as string | undefined,
        sortBy: (sortBy as 'createdAt' | 'originalName' | 'fileSize') || undefined,
        sortOrder: (sortOrder as 'ASC' | 'DESC') || undefined,
        status: status as string | undefined,
      },
      await projectScope(req),
    );

    sendSuccess(res, result, 'Files & assets fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function listProjects(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await filesAssetsService.listProjectsForAssets(req.user!.orgId, await projectScope(req));
    sendSuccess(res, result, 'Projects fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function listTasks(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { projectId } = req.params as { projectId: string };
    const result = await filesAssetsService.listTasksForProject(req.user!.orgId, projectId, await projectScope(req));
    sendSuccess(res, result, 'Tasks fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Project not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function listTaskFiles(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { taskId } = req.params as { taskId: string };
    const result = await filesAssetsService.listFilesForTask(req.user!.orgId, taskId, await projectScope(req));
    sendSuccess(res, result, 'Files fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Task not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}
