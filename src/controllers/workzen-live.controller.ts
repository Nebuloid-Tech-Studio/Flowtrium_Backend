import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import * as live from '../services/workzen-live.service';
import { LiveScreensError, toLiveScreensError } from '../services/workzen-live.errors';
import { withLiveScreensGrant } from '../services/live-screens-entitlement.service';

/**
 * Live-screen endpoints. Every handler takes the organization and the Owner from the authenticated session
 * (req.user) and nowhere else. The only value read from the request is a Flowtrium employee id (body) and a session
 * id (path), and both are checked against that organization and Owner in the service.
 *
 * Responses that can carry a secret (an approval URL, a viewer ticket) are marked no-store. Nothing here logs a
 * request body, a ticket, a verifier or an approval URL.
 */

function noStore(res: Response): void {
  res.set('Cache-Control', 'no-store');
}

function sendLiveError(res: Response, err: LiveScreensError): void {
  if (err.retryAfterMs) res.set('Retry-After', String(Math.ceil(err.retryAfterMs / 1000)));
  console.warn(`[WorkZen live] ${err.code}`);
  res.status(err.status).json({ success: false, code: err.code, message: err.message });
}

async function handle(req: AuthRequest, res: Response, next: NextFunction, work: () => Promise<void>): Promise<void> {
  try {
    await withLiveScreensGrant(req.user!.orgId, work);
  } catch (err) {
    const mapped = toLiveScreensError(err);
    if (mapped) {
      sendLiveError(res, mapped);
      return;
    }
    next(err);
  }
}

const ids = (req: AuthRequest) => ({ orgId: req.user!.orgId, userId: req.user!.userId });

export async function status(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    noStore(res);
    sendSuccess(res, await live.getLiveScreensStatus(orgId, userId), 'Live screens status');
  });
}

/** Explicit, Owner-started permission upgrade. Returns WorkZen's authorisation URL; nothing is changed until it is approved there. */
export async function authorize(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    const authorizationUrl = await live.startLiveScreensAuthorization(orgId, userId);
    noStore(res);
    sendSuccess(res, { authorizationUrl }, 'WorkZen authorisation URL generated');
  });
}

export async function requestLink(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    const result = await live.requestOwnerLink(orgId, userId);
    noStore(res);
    sendSuccess(res, result, 'Open the approval link in WorkZen to link your owner account', 201);
  });
}

export async function completeLink(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    noStore(res);
    sendSuccess(res, { link: await live.completeOwnerLink(orgId, userId) }, 'WorkZen owner linked');
  });
}

export async function getLink(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    noStore(res);
    sendSuccess(res, { link: await live.getOwnerLink(orgId, userId) }, 'WorkZen link');
  });
}

export async function revokeLink(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    await live.revokeOwnerLink(orgId, userId, 'OWNER_UNLINKED');
    noStore(res);
    sendSuccess(res, { link: await live.getOwnerLink(orgId, userId) }, 'WorkZen link withdrawn');
  });
}

export async function employees(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    noStore(res);
    sendSuccess(res, { items: await live.listLiveEmployees(orgId, userId) }, 'Employees available for live viewing');
  });
}

export async function startSession(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const employeeId = (req.body as { employeeId?: unknown } | undefined)?.employeeId;
  if (typeof employeeId !== 'number' || !Number.isInteger(employeeId) || employeeId <= 0) {
    return sendError(res, 'employeeId must be a positive integer', 400);
  }
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    noStore(res);
    sendSuccess(res, { session: await live.startLiveSession(orgId, userId, employeeId) }, 'Live session started', 201);
  });
}

export async function getSession(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    noStore(res);
    sendSuccess(res, { session: await live.getLiveSession(orgId, userId, String(req.params.sessionId)) }, 'Live session');
  });
}

export async function issueTicket(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    const ticket = await live.issueViewerTicket(orgId, userId, String(req.params.sessionId));
    noStore(res);
    sendSuccess(res, ticket, 'Viewer ticket issued', 201);
  });
}

export async function stopSession(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await handle(req, res, next, async () => {
    const { orgId, userId } = ids(req);
    noStore(res);
    sendSuccess(res, { session: await live.stopLiveSession(orgId, userId, String(req.params.sessionId)) }, 'Live session stopped');
  });
}
