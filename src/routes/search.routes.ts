import { Router, Response, NextFunction } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { User } from '../models/user.model';
import { RolePermission } from '../models/role-permission.model';
import { Permission } from '../models/permission.model';
import { globalSearch } from '../services/search.service';
import { sendSuccess } from '../utils/response';
import { AccessLevel, AuthRequest } from '../types';

const router = Router();

/** Projects are only offered to people whose role may open the project pages. */
async function canViewProjects(userId: number): Promise<boolean> {
  const user = await User.findByPk(userId, { attributes: ['roleId'] });
  if (!user) return false;
  const grant = await RolePermission.findOne({
    where: { roleId: user.roleId },
    attributes: ['accessLevel'],
    include: [{ model: Permission, attributes: [], where: { key: 'VIEW_PROJECTS' } }],
  });
  return !!grant && grant.accessLevel !== AccessLevel.NONE;
}

router.use(authenticate);

router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { role, userId, orgId } = req.user!;
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const includeProjects = await canViewProjects(userId);
    sendSuccess(res, await globalSearch(role, userId, orgId, q, { includeProjects }), 'Search results');
  } catch (err) {
    next(err);
  }
});

export default router;
