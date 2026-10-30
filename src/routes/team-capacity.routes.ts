import { Router, Response, NextFunction } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { getTeamCapacity, setWeeklyHours } from '../services/team-capacity.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest, Role } from '../types';

const router = Router();

// Workload is about other people's time, so only management sees and changes it.
router.use(authenticate, authorize(Role.OWNER, Role.ADMIN, Role.MANAGER));

router.get('/:departmentId/capacity', async (req: AuthRequest, res: Response, next: NextFunction) => {
  const departmentId = Number(req.params.departmentId);
  if (!Number.isInteger(departmentId) || departmentId < 1) {
    sendError(res, 'Invalid team', 400);
    return;
  }
  try {
    sendSuccess(res, await getTeamCapacity(req.user!.orgId, departmentId), 'Team capacity fetched');
  } catch (err) {
    if ((err as Error).message === 'Department not found') {
      sendError(res, 'Team not found', 404);
      return;
    }
    next(err);
  }
});

router.put('/capacity/:userId', async (req: AuthRequest, res: Response, next: NextFunction) => {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId < 1) {
    sendError(res, 'Invalid person', 400);
    return;
  }
  try {
    const result = await setWeeklyHours(req.user!.orgId, req.user!.userId, userId, Number(req.body?.weeklyHours));
    sendSuccess(res, result, 'Weekly hours saved');
  } catch (err) {
    const message = (err as Error).message;
    if (message === 'User not found') {
      sendError(res, message, 404);
      return;
    }
    if (message.startsWith('Weekly hours')) {
      sendError(res, message, 400);
      return;
    }
    next(err);
  }
});

export default router;
