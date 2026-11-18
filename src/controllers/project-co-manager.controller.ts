import { Response, NextFunction } from 'express';
import * as coManagerService from '../services/project-co-manager.service';
import { deleteProject } from '../services/project.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest, Role as RoleEnum } from '../types';

const KNOWN_ERRORS: Record<string, number> = {
  'Project not found': 404,
  'Deletion request not found': 404,
  'User not found in your organization': 404,
  'This person is not a co-manager on this project': 404,
  'Forbidden': 403,
  'Only the project manager can request deletion': 403,
  'Only the Owner can decide a deletion request': 403,
  'Only a Manager can be a co-manager': 400,
  'The project manager is already in charge of this project': 400,
  'This person is already a co-manager on this project': 409,
  'A deletion request for this project is already waiting for the Owner': 409,
  'This deletion request was already decided': 409,
};

const FORBIDDEN_TEXT: Record<string, string> = {
  'Forbidden': 'Only the Owner or the project manager can change co-managers of this project',
};

function actorOf(req: AuthRequest) {
  return { userId: req.user!.userId, role: req.user!.role as RoleEnum };
}

function handle(res: Response, next: NextFunction, err: unknown) {
  if (err instanceof Error && KNOWN_ERRORS[err.message]) {
    sendError(res, FORBIDDEN_TEXT[err.message] ?? err.message, KNOWN_ERRORS[err.message]);
    return;
  }
  next(err);
}

function parseUserId(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await coManagerService.listCoManagers(req.user!.orgId, req.params.id as string, actorOf(req));
    sendSuccess(res, rows, 'Co-managers fetched successfully');
  } catch (err) {
    handle(res, next, err);
  }
}

export async function candidates(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await coManagerService.listCoManagerCandidates(req.user!.orgId, req.params.id as string, actorOf(req));
    sendSuccess(res, rows, 'Co-manager candidates fetched successfully');
  } catch (err) {
    handle(res, next, err);
  }
}

export async function add(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = parseUserId(req.body?.userId);
    if (!userId) return sendError(res, 'A valid userId is required', 400);
    const result = await coManagerService.addCoManager(
      req.user!.orgId,
      req.params.id as string,
      userId,
      req.body?.permissions,
      actorOf(req),
    );
    sendSuccess(res, result, 'Co-manager added successfully', 201);
  } catch (err) {
    handle(res, next, err);
  }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return sendError(res, 'A valid userId is required', 400);
    const result = await coManagerService.updateCoManager(
      req.user!.orgId,
      req.params.id as string,
      userId,
      req.body?.permissions,
      actorOf(req),
    );
    sendSuccess(res, result, 'Co-manager permissions updated');
  } catch (err) {
    handle(res, next, err);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return sendError(res, 'A valid userId is required', 400);
    const result = await coManagerService.removeCoManager(req.user!.orgId, req.params.id as string, userId, actorOf(req));
    sendSuccess(res, result, 'Co-manager removed');
  } catch (err) {
    handle(res, next, err);
  }
}

export async function listDeletionRequests(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await coManagerService.listDeletionRequests(req.user!.orgId, req.params.id as string, actorOf(req));
    sendSuccess(res, rows, 'Deletion requests fetched successfully');
  } catch (err) {
    handle(res, next, err);
  }
}

export async function requestDeletion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const request = await coManagerService.requestProjectDeletion(req.user!.orgId, req.params.id as string, actorOf(req));
    sendSuccess(res, { id: request.id, status: request.status }, 'Deletion request sent to the Owner', 201);
  } catch (err) {
    handle(res, next, err);
  }
}

/** Approve: the request is marked approved and the project is deleted with the normal deletion routine. */
export async function approveDeletion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = actorOf(req);
    const outcome = await coManagerService.decideDeletionRequest(req.user!.orgId, req.params.requestId as string, 'APPROVE', actor);
    await deleteProject(actor.role, actor.userId, req.user!.orgId, outcome.projectId);
    sendSuccess(res, { deleted: true }, 'Project deleted');
  } catch (err) {
    handle(res, next, err);
  }
}

export async function rejectDeletion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await coManagerService.decideDeletionRequest(req.user!.orgId, req.params.requestId as string, 'REJECT', actorOf(req));
    sendSuccess(res, { rejected: true }, 'Deletion request rejected');
  } catch (err) {
    handle(res, next, err);
  }
}
