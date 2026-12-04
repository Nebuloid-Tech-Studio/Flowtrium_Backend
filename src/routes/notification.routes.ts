import { Router, Response, NextFunction } from 'express';
import { body, param } from 'express-validator';
import { authenticate } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validation.middleware';
import * as notifications from '../services/notification.service';
import { registerPushToken, unregisterPushToken } from '../services/push-notification.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

const router = Router();

router.use(authenticate);

router.post(
  '/devices/register',
  body('token').isString().isLength({ min: 20, max: 255 }),
  body('platform').optional().isIn(['android', 'ios']),
  validate,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      await registerPushToken(req.user!.userId, req.user!.orgId, req.body.token, req.body.platform ?? 'android');
      sendSuccess(res, null, 'Push device registered');
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/devices/unregister',
  body('token').isString().isLength({ min: 20, max: 255 }),
  validate,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      await unregisterPushToken(req.user!.userId, req.body.token);
      sendSuccess(res, null, 'Push device unregistered');
    } catch (err) {
      next(err);
    }
  },
);

router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = await notifications.listNotifications(
      req.user!.userId,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 20,
      req.query.unread === 'true',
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
