import { Router } from 'express';
import * as live from '../controllers/workzen-live.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { requireTrackingAccess } from '../middlewares/tracking-access.middleware';
import { requireLiveScreensEnabled } from '../middlewares/live-screens.middleware';
import { Role } from '../types';

// Mounted at /organization/workzen/live-screens (see workzen.routes.ts).
//
// Every route has the same guard, in this order:
//   authenticate               a valid session, and the user's current role and status are re-read
//   authorize(Role.OWNER)      Owners only. Managers, employees and the Super Admin get 403
//   requireLiveScreensEnabled  WORKZEN_LIVE_SCREENS_ENABLED must be "true", otherwise 404
//   requireTrackingAccess      the WORKZEN licence AND the Tracking rule, whatever the licence-enforcement switch says
//
// The organization and the Owner always come from the session, never from the request.
const router = Router();
const guard = [authenticate, authorize(Role.OWNER), requireLiveScreensEnabled, requireTrackingAccess];

router.get('/status', ...guard, live.status);
router.post('/authorize', ...guard, live.authorize);

router.get('/link', ...guard, live.getLink);
router.post('/link', ...guard, live.requestLink);
router.post('/link/complete', ...guard, live.completeLink);
router.delete('/link', ...guard, live.revokeLink);

router.get('/employees', ...guard, live.employees);
router.post('/sessions', ...guard, live.startSession);
router.get('/sessions/:sessionId', ...guard, live.getSession);
router.post('/sessions/:sessionId/ticket', ...guard, live.issueTicket);
router.post('/sessions/:sessionId/stop', ...guard, live.stopSession);

export default router;
