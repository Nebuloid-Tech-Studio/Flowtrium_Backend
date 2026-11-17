import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { authenticateAgent } from '../services/device-agent.service';
import { sendError } from '../utils/response';

/** Employee JWT plus a registered device credential; org is always taken from the JWT. */
export async function requireAgent(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user) { sendError(res, 'Authentication required', 401); return; }
  try {
    const agent = await authenticateAgent(req.user.orgId, req.get('X-Agent-Key') ?? '', req.get('X-Agent-Secret') ?? '');
    if (!agent) { sendError(res, 'An active registered attendance device is required', 401); return; }
    req.agent = { id: agent.id, organizationId: agent.organizationId };
    next();
  } catch (error) { next(error); }
}
