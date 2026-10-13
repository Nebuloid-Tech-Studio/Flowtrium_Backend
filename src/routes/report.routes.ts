import { Router, Response, NextFunction } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/permission.middleware';
import { getTaskReport } from '../services/report.service';
import { sendSuccess } from '../utils/response';
import { AuthRequest } from '../types';

const router = Router();

router.use(authenticate);

router.get('/tasks', requirePermission('VIEW_REPORTS'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { role, userId, orgId } = req.user!;
    sendSuccess(res, await getTaskReport(role, userId, orgId), 'Report fetched successfully');
  } catch (err) {
    next(err);
  }
});

export default router;
