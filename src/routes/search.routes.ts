import { Router, Response, NextFunction } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { getEffectivePermissions } from '../services/effective-permissions.service';
import { globalSearch } from '../services/search.service';
import { sendSuccess } from '../utils/response';
import { AccessLevel, AuthRequest } from '../types';

const router = Router();


router.use(authenticate);

router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { role, userId, orgId } = req.user!;
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const permissions = await getEffectivePermissions(userId, orgId);
    const includeProjects = (permissions.get('VIEW_PROJECTS') ?? AccessLevel.NONE) !== AccessLevel.NONE;
    sendSuccess(res, await globalSearch(role, userId, orgId, q, { includeProjects }), 'Search results');
  } catch (err) {
    next(err);
  }
});

export default router;
