import { Router } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { requireAgent } from '../middlewares/agent.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { requirePermission } from '../middlewares/permission.middleware';
import { rateLimit } from '../middlewares/rate-limit.middleware';
import { validate } from '../middlewares/validation.middleware';
import { Role } from '../types';
import * as controller from '../controllers/attendance.controller';
import * as validation from '../validations/attendance.validation';

const router = Router();
router.use(authenticate, requirePermission('VIEW_ATTENDANCE'));
const agentLimit = rateLimit({ windowMs: 60000, max: 120, message: 'Too many attendance requests. Try again in a minute.' });
router.post('/check-in', agentLimit, requireAgent, validation.checkInValidation, validate, controller.checkIn);
router.post('/check-out', agentLimit, requireAgent, validation.sessionValidation, validate, controller.transition('check-out'));
router.post('/break/start', agentLimit, requireAgent, validation.breakStartValidation, validate, controller.transition('break-start'));
router.post('/break/end', agentLimit, requireAgent, validation.breakEndValidation, validate, controller.transition('break-end'));
router.get('/current', controller.current);
router.get('/my-sessions', validation.listAttendanceValidation, validate, controller.mySessions);
router.get('/my-summary', validation.listAttendanceValidation, validate, controller.mySummary);
// Organization-wide records are Owner-only. Managers see only their own records (my-sessions, my-summary).
router.use(authorize(Role.OWNER), requirePermission('MANAGE_ATTENDANCE'));
router.get('/sessions', validation.listAttendanceValidation, validate, controller.sessions);
router.get('/summary', validation.listAttendanceValidation, validate, controller.summary);
export default router;
