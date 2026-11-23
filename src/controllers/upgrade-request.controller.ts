import { Response } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import { UpgradeRequestError, getWorkzenRequestState, submitWorkzenRequest } from '../services/upgrade-request.service';
import * as reviewService from '../services/upgrade-request-review.service';

// UNTESTED and INACTIVE (Step 7). Mounted by nothing yet. See GUIDE licensing-step7.md for the mount order.

/** Known errors keep their message. Anything else (for example, the table is not registered yet) becomes a generic 503. */
function respondWithError(err: unknown, res: Response, fallback: string): void {
  if (err instanceof UpgradeRequestError) {
    sendError(res, err.message, err.statusCode);
    return;
  }
  console.error(`[upgrade-requests] storage error: ${err instanceof Error ? err.name : 'unknown error'}`);
  sendError(res, fallback, 503);
}

const UNAVAILABLE = 'Upgrade requests are not available on this server yet.';

// Tenant

export async function getWorkzenRequest(req: AuthRequest, res: Response): Promise<void> {
  try {
    sendSuccess(res, await getWorkzenRequestState(req.user!.orgId), 'WorkZen request state retrieved');
  } catch (err) {
    respondWithError(err, res, UNAVAILABLE);
  }
}

export async function createWorkzenRequest(req: AuthRequest, res: Response): Promise<void> {
  // The organization and the requester come only from the verified token.
  const message = typeof req.body?.message === 'string' ? req.body.message : null;
  try {
    const state = await submitWorkzenRequest(req.user!.orgId, req.user!.userId, req.user!.role, message);
    sendSuccess(res, state, 'WorkZen access request submitted', 201);
  } catch (err) {
    respondWithError(err, res, 'The request was not submitted. Nothing was changed. Try again.');
  }
}

// Super Admin

export async function listRequests(req: AuthRequest, res: Response): Promise<void> {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const organizationId = typeof req.query.organizationId === 'string' ? req.query.organizationId : undefined;
  try {
    sendSuccess(res, await reviewService.listUpgradeRequests({ status, organizationId }), 'Upgrade requests retrieved');
  } catch (err) {
    respondWithError(err, res, UNAVAILABLE);
  }
}

export async function getRequest(req: AuthRequest, res: Response): Promise<void> {
  try {
    sendSuccess(res, await reviewService.getUpgradeRequest(req.params.id as string), 'Upgrade request retrieved');
  } catch (err) {
    respondWithError(err, res, UNAVAILABLE);
  }
}

export async function approveRequest(req: AuthRequest, res: Response): Promise<void> {
  const note = typeof req.body?.note === 'string' && req.body.note.trim() ? req.body.note.trim() : null;
  try {
    const result = await reviewService.approveUpgradeRequest(
      req.params.id as string,
      { id: req.user!.userId, email: req.user!.email },
      note,
    );
    sendSuccess(res, result, 'WorkZen access approved');
  } catch (err) {
    respondWithError(err, res, 'The approval was not saved. Nothing was changed. Try again.');
  }
}

export async function rejectRequest(req: AuthRequest, res: Response): Promise<void> {
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  try {
    const result = await reviewService.rejectUpgradeRequest(
      req.params.id as string,
      { id: req.user!.userId, email: req.user!.email },
      note,
    );
    sendSuccess(res, result, 'WorkZen request rejected');
  } catch (err) {
    respondWithError(err, res, 'The rejection was not saved. Nothing was changed. Try again.');
  }
}
