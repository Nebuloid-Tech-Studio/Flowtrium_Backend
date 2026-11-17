import { Response, NextFunction } from 'express';
import { getEffectivePermissions, getPermissionOverrides } from '../services/effective-permissions.service';
import { AccessLevel, AuthRequest, Role } from '../types';
import { sendError } from '../utils/response';

const ACCESS_LEVEL_RANK: Record<AccessLevel, number> = {
  [AccessLevel.NONE]: 0,
  [AccessLevel.VIEW]: 1,
  [AccessLevel.CREATE_UPDATE]: 2,
  [AccessLevel.FULL]: 3,
};

// Existing record-level checks continue to authorize assigned work. Explicit workspace
// and user changes add an access ceiling to those workflows, including explicit NONE.
export function requirePermissionOverride(permissionKey: string, minimumLevel: AccessLevel = AccessLevel.VIEW) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) { sendError(res, 'Authentication required', 401); return; }
    try {
      req.permissionOverridesMap ??= await getPermissionOverrides(req.user.userId, req.user.orgId);
      const level = req.permissionOverridesMap.get(permissionKey);
      if (level !== undefined && ACCESS_LEVEL_RANK[level] < ACCESS_LEVEL_RANK[minimumLevel]) {
        sendError(res, 'Insufficient permissions', 403);
        return;
      }
      next();
    } catch (error) { next(error); }
  };
}

export function requireModuleOverride(module: string) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    const actions: Record<string, [string, AccessLevel]> = {
      GET: ['VIEW', AccessLevel.VIEW], POST: ['CREATE', AccessLevel.CREATE_UPDATE],
      PUT: ['EDIT', AccessLevel.CREATE_UPDATE], PATCH: ['EDIT', AccessLevel.CREATE_UPDATE],
      DELETE: ['DELETE', AccessLevel.FULL],
    };
    const action = actions[req.method];
    if (!action) { next(); return; }
    return requirePermissionOverride(`${action[0]}_${module}`, action[1])(req, res, next);
  };
}

export function requirePermission(
  permissionKey: string,
  minimumLevel: AccessLevel = AccessLevel.VIEW,
) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      sendError(res, 'Authentication required', 401);
      return;
    }

    if (req.user.role === Role.SUPER_ADMIN) {
      sendError(res, 'Insufficient permissions', 403);
      return;
    }

    try {
      if (!req.permissionsMap) {
        req.permissionsMap = await getEffectivePermissions(req.user.userId, req.user.orgId);
      }

      const userLevel = req.permissionsMap.get(permissionKey) ?? AccessLevel.NONE;

      if (ACCESS_LEVEL_RANK[userLevel] < ACCESS_LEVEL_RANK[minimumLevel]) {
        sendError(res, 'Insufficient permissions', 403);
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
