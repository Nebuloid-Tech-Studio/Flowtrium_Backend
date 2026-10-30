import { Router, Response, NextFunction } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { TaskStatus } from '../models/task-status.model';
import { sendSuccess } from '../utils/response';
import { AuthRequest } from '../types';

const router = Router();

router.use(authenticate);

// Every task status of the organization, in order, for status pickers.
router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const statuses = await TaskStatus.findAll({
      where: { organizationId: req.user!.orgId, isArchived: false },
      attributes: ['id', 'name', 'color', 'sortOrder', 'isDefault', 'isCompleted'],
      order: [['sortOrder', 'ASC']],
    });
    sendSuccess(res, statuses, 'Task statuses fetched');
  } catch (err) {
    next(err);
  }
});

export default router;
