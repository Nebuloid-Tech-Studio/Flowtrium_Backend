import { NextFunction, Request, Response } from 'express';
import { invalidateOrganization } from '../services/review-obligation-cache';

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * After every write that succeeds, forget the organization's cached review counts. The counts are read again on the next
 * request, so a change (an assignment, a status, a membership, a permission) is never hidden behind an old answer. It runs
 * after the response is sent, when the write has already been committed.
 */
export function clearReviewCacheAfterWrites(req: Request, res: Response, next: NextFunction): void {
  if (!WRITES.has(req.method)) {
    next();
    return;
  }
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    const organizationId = (req as Request & { user?: { orgId?: string } }).user?.orgId;
    if (organizationId) invalidateOrganization(organizationId);
  });
  next();
}
