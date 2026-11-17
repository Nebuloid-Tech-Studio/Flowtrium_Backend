import { Router } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { requirePermission } from '../middlewares/permission.middleware';
import { validate } from '../middlewares/validation.middleware';
import { AccessLevel, Role } from '../types';
import * as controller from '../controllers/attendance.controller';
import * as validation from '../validations/attendance.validation';

const router = Router();
router.use(authenticate, authorize(Role.OWNER, Role.MANAGER), requirePermission('MANAGE_DEVICES'));
router.get('/', controller.listAgents);
router.post('/', requirePermission('MANAGE_DEVICES', AccessLevel.CREATE_UPDATE), validation.createAgentValidation, validate, controller.registerAgent);
router.patch('/:id', requirePermission('MANAGE_DEVICES', AccessLevel.CREATE_UPDATE), validation.updateAgentValidation, validate, controller.updateAgent);
router.delete('/:id', authorize(Role.OWNER), requirePermission('MANAGE_DEVICES', AccessLevel.FULL), validation.agentIdValidation, validate, controller.revokeAgent);
export default router;
