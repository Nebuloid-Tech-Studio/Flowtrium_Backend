import { requireModuleOverride } from '../middlewares/permission.middleware';
import { Router } from 'express';
import * as approvalWorkflowController from '../controllers/approval-workflow.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import { updateWorkflowValidation } from '../validations/approval-workflow.validation';
import { Role } from '../types';

const router = Router();
router.use(authenticate, requireModuleOverride('SETTINGS'));

router.get(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  approvalWorkflowController.getWorkflow,
);

router.patch(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  updateWorkflowValidation,
  validate,
  approvalWorkflowController.updateWorkflow,
);

export default router;
