import { Router } from 'express';
import * as workzenController from '../controllers/workzen.controller';
import * as workzenData from '../controllers/workzen-data.controller';
import { receiveWorkzenWebhook } from '../controllers/workzen-webhook.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { requirePermission } from '../middlewares/permission.middleware';
import { Role } from '../types';

// Mounted at /organization/workzen, ahead of /organization (which authenticates every request).
const router = Router();

router.post(
  '/connect',
  authenticate,
  authorize(Role.OWNER),
  workzenController.isConfigured,
  workzenController.connect,
);

// Public: reached by WorkZen's browser redirect. Authorised by the one-time state instead.
router.get('/callback', workzenController.callback);

router.get('/status', authenticate, authorize(Role.OWNER), workzenController.status);

router.post('/disconnect', authenticate, authorize(Role.OWNER), workzenController.disconnect);

// Personal read for every role. Scoped to the authenticated user's verified WorkZen mapping only.
router.get('/me/attendance', authenticate, requirePermission('VIEW_ATTENDANCE'), workzenData.myAttendance);
// Same mapping-scoped pattern as /me/attendance. Reuses VIEW_ATTENDANCE: there is no separate
// leave permission, and this is "my own data only", the same default every role already has.
router.get('/me/leave', authenticate, requirePermission('VIEW_ATTENDANCE'), workzenData.myLeave);
// Same mapping-scoped pattern, same reused permission, same "my own data only" rule.
router.get('/me/holidays', authenticate, requirePermission('VIEW_ATTENDANCE'), workzenData.myHolidays);
// Same mapping-scoped pattern, same reused permission. Read-only: no submit/approve/reject route exists.
router.get('/me/corrections', authenticate, requirePermission('VIEW_ATTENDANCE'), workzenData.myCorrections);

// Owner-only reads. Values are WorkZen's own; Flowtrium does not recalculate them.
router.get('/employees', authenticate, authorize(Role.OWNER), workzenData.listEmployees);
router.post('/employees/suggest', authenticate, authorize(Role.OWNER), workzenData.suggestEmployees);
router.get('/attendance/status', authenticate, authorize(Role.OWNER), workzenData.attendanceStatus);
router.get('/attendance/sessions', authenticate, authorize(Role.OWNER), workzenData.attendanceSessions);
router.get('/attendance/summary', authenticate, authorize(Role.OWNER), workzenData.attendanceSummary);
router.get('/attendance/idle', authenticate, authorize(Role.OWNER), workzenData.attendanceIdle);

// Separate mount for WorkZen's server-to-server deliveries. Authenticated by signature, not by a user.
// The connection id in the path selects the secret. The raw body is kept by app.ts for this prefix.
export const workzenWebhookRouter = Router();
workzenWebhookRouter.post('/webhook/:connectionId', receiveWorkzenWebhook);

export default router;
