import { Response, NextFunction } from 'express';
import { verifyAccessToken } from '../utils/jwt';
import { AuthRequest, JwtPayload } from '../types';
import { sendError } from '../utils/response';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { OrganizationSetting } from '../models/organization.model';
import { getAccessBlock, getClosureScope } from '../utils/account-status';
import { getRoleName } from '../services/auth.service';

function readToken(req: AuthRequest, res: Response): JwtPayload | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    sendError(res, 'Authentication required', 401);
    return null;
  }
  try {
    return verifyAccessToken(header.split(' ')[1]);
  } catch {
    sendError(res, 'Invalid or expired token', 401);
    return null;
  }
}

export async function authenticate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const payload = readToken(req, res);
  if (!payload) return;

  // Account-closure tokens only work on the closure endpoints.
  if (payload.scope === 'closure') {
    sendError(res, 'Authentication required', 401);
    return;
  }
  req.user = payload;

  try {
    // Checked on every request so deactivation applies immediately, not when the token expires.
    const user = await User.findByPk(payload.userId, {
      attributes: ['id', 'email', 'roleId', 'status', 'deletionScheduledFor'],
      include: [{ model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] }],
    });
    const blocked = getAccessBlock(user);
    if (blocked) {
      sendError(res, blocked, 401);
      return;
    }
    // A role changed by the Owner applies from the next request, not from the next sign-in.
    try {
      const current = await getRoleName(user!);
      if (current !== payload.role) req.user = { ...payload, role: current as JwtPayload['role'] };
    } catch {
      // Role could not be read: keep the role from the token.
    }
    next();
  } catch (err) {
    next(err);
  }
}

/** Accepts only account-closure tokens, and only while the account is still awaiting deletion. */
export async function authenticateClosure(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const payload = readToken(req, res);
  if (!payload) return;

  if (payload.scope !== 'closure') {
    sendError(res, 'Authentication required', 401);
    return;
  }
  req.user = payload;

  try {
    const user = await User.findByPk(payload.userId, {
      attributes: ['id', 'status', 'deletionScheduledFor'],
      include: [
        { model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] },
        { model: Role, attributes: ['name'] },
      ],
    });
    const closureScope = user ? getClosureScope(user, (user.role?.name ?? '').toUpperCase()) : null;
    if (!closureScope) {
      sendError(res, 'This page is no longer available. Please sign in again.', 401);
      return;
    }
    req.closureScope = closureScope;
    next();
  } catch (err) {
    next(err);
  }
}
