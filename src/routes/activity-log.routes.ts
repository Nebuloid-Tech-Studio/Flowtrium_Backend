import { Router, Response, NextFunction } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/permission.middleware';
import { ActivityKind, listActivityLogs } from '../services/activity-log.service';
import { sendSuccess } from '../utils/response';
import { AuthRequest } from '../types';

const router = Router();

const KINDS: ActivityKind[] = ['ALL', 'TASKS', 'PROJECTS', 'SIGN_INS'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.use(authenticate);

router.get('/', requirePermission('VIEW_TASKS'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { role, userId, orgId } = req.user!;
    const data = await listActivityLogs(role, userId, orgId, {
      page: Number(req.query.page) || undefined,
      limit: Number(req.query.limit) || undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      projectId: typeof req.query.projectId === 'string' && UUID.test(req.query.projectId) ? req.query.projectId : undefined,
      kind: KINDS.includes(req.query.kind as ActivityKind) ? (req.query.kind as ActivityKind) : 'ALL',
    });
    sendSuccess(res, data, 'Activity logs fetched successfully');
  } catch (err) {
    next(err);
  }
});

export default router;
