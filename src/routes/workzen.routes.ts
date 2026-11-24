import { Router } from 'express';
import * as workzenController from '../controllers/workzen.controller';
import * as workzenData from '../controllers/workzen-data.controller';
import { receiveWorkzenWebhook } from '../controllers/workzen-webhook.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { requireWorkzenLicense } from '../middlewares/entitlement.middleware';
import { requireTrackingAccess } from '../middlewares/tracking-access.middleware';
import { requirePermission } from '../middlewares/permission.middleware';
import { Role } from '../types';
import liveScreensRouter from './workzen-live.routes';

// Mounted at /organization/workzen, ahead of /organization (which authenticates every request).
//
// Licence (UNTESTED): requireWorkzenLicense sits after authenticate and the role/permission checks on the connect and
// data routes. It does nothing unless WORKZEN_LICENSE_ENFORCEMENT=true; then an organization without an ENABLED WORKZEN
// entitlement gets 403 FEATURE_LOCKED. Deliberately NOT applied to /callback (WorkZen's browser redirect, authorised by
// its one-time state), /status and /disconnect (so an unlicensed organization can still see and clear its
// connection), or the webhook router (WorkZen's signed server-to-server deliveries).
const router = Router();

router.post(
  '/connect',
  authenticate,
  authorize(Role.OWNER),
  requireWorkzenLicense,
  workzenController.isConfigured,
  workzenController.connect,
);

// Public: reached by WorkZen's browser redirect. Authorised by the one-time state instead.
router.get('/callback', workzenController.callback);

router.get('/status', authenticate, authorize(Role.OWNER), workzenController.status);

router.post('/disconnect', authenticate, authorize(Role.OWNER), workzenController.disconnect);

// Personal read for every role. Scoped to the authenticated user's verified WorkZen mapping only.
router.get('/me/attendance', authenticate, requirePermission('VIEW_ATTENDANCE'), requireWorkzenLicense, workzenData.myAttendance);
// Same mapping-scoped pattern as /me/attendance. Reuses VIEW_ATTENDANCE: there is no separate
// leave permission, and this is "my own data only", the same default every role already has.
router.get('/me/leave', authenticate, requirePermission('VIEW_ATTENDANCE'), requireWorkzenLicense, workzenData.myLeave);
// Same mapping-scoped pattern, same reused permission, same "my own data only" rule.
router.get('/me/holidays', authenticate, requirePermission('VIEW_ATTENDANCE'), requireWorkzenLicense, workzenData.myHolidays);
// Same mapping-scoped pattern, same reused permission. Read-only: no submit/approve/reject route exists.
router.get('/me/corrections', authenticate, requirePermission('VIEW_ATTENDANCE'), requireWorkzenLicense, workzenData.myCorrections);

// Owner-only reads. Values are WorkZen's own; Flowtrium does not recalculate them.
router.get('/employees', authenticate, authorize(Role.OWNER), requireWorkzenLicense, workzenData.listEmployees);
router.post('/employees/suggest', authenticate, authorize(Role.OWNER), requireWorkzenLicense, workzenData.suggestEmployees);
// Tracking-specific: live status and idle time are for the Tracking screen only. requireTrackingAccess always checks
// the WORKZEN licence AND the Tracking rule, whatever WORKZEN_LICENSE_ENFORCEMENT says.
router.get('/attendance/status', authenticate, authorize(Role.OWNER), requireTrackingAccess, workzenData.attendanceStatus);
router.get('/attendance/sessions', authenticate, authorize(Role.OWNER), requireWorkzenLicense, workzenData.attendanceSessions);
router.get('/attendance/summary', authenticate, authorize(Role.OWNER), requireWorkzenLicense, workzenData.attendanceSummary);
router.get('/attendance/idle', authenticate, authorize(Role.OWNER), requireTrackingAccess, workzenData.attendanceIdle);

// Live screens: Owner-only, behind WORKZEN_LIVE_SCREENS_ENABLED and effective Tracking access. See workzen-live.routes.ts.
router.use('/live-screens', liveScreensRouter);

// Separate mount for WorkZen's server-to-server deliveries. Authenticated by signature, not by a user.
// The connection id in the path selects the secret. The raw body is kept by app.ts for this prefix.
export const workzenWebhookRouter = Router();
workzenWebhookRouter.post('/webhook/:connectionId', receiveWorkzenWebhook);

export default router;
