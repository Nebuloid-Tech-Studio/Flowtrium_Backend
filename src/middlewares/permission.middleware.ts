import { Response, NextFunction } from 'express';
import { User } from '../models/user.model';
import { RolePermission } from '../models/role-permission.model';
import { Permission } from '../models/permission.model';
import { AccessLevel, AuthRequest, Role } from '../types';
import { sendError } from '../utils/response';

const ACCESS_LEVEL_RANK: Record<AccessLevel, number> = {
  [AccessLevel.NONE]: 0,
  [AccessLevel.VIEW]: 1,
  [AccessLevel.CREATE_UPDATE]: 2,
  [AccessLevel.FULL]: 3,
};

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
        const user = await User.findByPk(req.user.userId, {
          attributes: ['roleId'],
        });
        if (!user) {
          sendError(res, 'User not found', 404);
          return;
        }

        const rolePermissions = await RolePermission.findAll({
          where: { roleId: user.roleId },
          include: [{ model: Permission, attributes: ['key'] }],
          attributes: ['accessLevel'],
        });

        req.permissionsMap = new Map(
          rolePermissions.map((rp) => [rp.permission.key, rp.accessLevel]),
        );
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
