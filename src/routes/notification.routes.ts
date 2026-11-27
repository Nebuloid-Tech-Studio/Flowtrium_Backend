import { Router, Response, NextFunction } from 'express';
import { param } from 'express-validator';
import { authenticate } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validation.middleware';
import * as notifications from '../services/notification.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

const router = Router();

router.use(authenticate);

router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = await notifications.listNotifications(
      req.user!.userId,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 20,
      req.query.unread === 'true',
      { organizationId: req.user!.orgId, role: req.user!.role },
    );
    sendSuccess(res, data, 'Notifications fetched successfully');
  } catch (err) {
    next(err);
  }
});

router.get('/unread-count', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, { unread: await notifications.countUnread(req.user!.userId) }, 'Unread count fetched');
  } catch (err) {
    next(err);
  }
});

router.post('/read-all', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, { updated: await notifications.markAllRead(req.user!.userId) }, 'All notifications marked as read');
  } catch (err) {
    next(err);
  }
});

router.post(
  '/:id/read',
  param('id').isUUID().withMessage('Invalid notification id'),
  validate,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const found = await notifications.markRead(req.user!.userId, req.params.id as string);
      if (!found) {
        sendError(res, 'Notification not found', 404);
        return;
      }
      sendSuccess(res, null, 'Notification marked as read');
    } catch (err) {
      next(err);
    }
  },
);

export default router;
