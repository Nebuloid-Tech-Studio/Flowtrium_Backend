import { Router, Response, NextFunction } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { UserPreference } from '../models/user-preference.model';
import { NOTIFICATION_TYPES, NotificationType } from '../services/notification.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

const router = Router();

export const START_PAGES = ['dashboard', 'projects', 'tasks', 'calendar', 'messages'];
export const CALENDAR_VIEWS = ['month', 'week', 'day'];

function toDto(row: UserPreference | null) {
  return {
    mutedNotificationTypes: row?.mutedNotificationTypes ?? [],
    startPage: row?.startPage ?? 'dashboard',
    calendarView: row?.calendarView ?? 'month',
  };
}

router.use(authenticate);

router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const row = await UserPreference.findByPk(req.user!.userId);
    sendSuccess(res, { ...toDto(row), notificationTypes: NOTIFICATION_TYPES }, 'Preferences fetched');
  } catch (err) {
    next(err);
  }
});

router.put('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  const body = req.body ?? {};
  const changes: Record<string, unknown> = {};

  if (body.mutedNotificationTypes !== undefined) {
    const list = body.mutedNotificationTypes;
    if (!Array.isArray(list) || list.some((t: unknown) => !NOTIFICATION_TYPES.includes(t as NotificationType))) {
      sendError(res, 'Unknown notification type', 400);
      return;
    }
    changes.mutedNotificationTypes = [...new Set(list as string[])];
  }
  if (body.startPage !== undefined) {
    if (!START_PAGES.includes(body.startPage)) {
      sendError(res, 'Unknown start page', 400);
      return;
    }
    changes.startPage = body.startPage;
  }
  if (body.calendarView !== undefined) {
    if (!CALENDAR_VIEWS.includes(body.calendarView)) {
      sendError(res, 'Unknown calendar view', 400);
      return;
    }
    changes.calendarView = body.calendarView;
  }

  try {
    const { userId, orgId } = req.user!;
    const existing = await UserPreference.findByPk(userId);
    const row = existing
      ? await existing.update(changes)
      : await UserPreference.create({ userId, organizationId: orgId, ...changes });
    sendSuccess(res, toDto(row), 'Preferences saved');
  } catch (err) {
    next(err);
  }
});

export default router;
