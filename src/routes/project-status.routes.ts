import { requireModuleOverride } from '../middlewares/permission.middleware';
import { Router } from 'express';
import * as projectStatusController from '../controllers/project-status.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  updateStatusValidation,
  statusIdParam,
  listStatusesValidation,
  reorderStatusesValidation,
} from '../validations/project-status.validation';
import { Role } from '../types';

const router = Router();
router.use(authenticate, requireModuleOverride('SETTINGS'));

router.get(
  '/options',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  projectStatusController.getStatusOptions,
);

router.get(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  listStatusesValidation,
  validate,
  projectStatusController.getStatuses,
);

router.get(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  statusIdParam,
  validate,
  projectStatusController.getStatusById,
);

router.patch(
  '/reorder',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  reorderStatusesValidation,
  validate,
  projectStatusController.reorderStatuses,
);

router.patch(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  [...statusIdParam, ...updateStatusValidation],
  validate,
  projectStatusController.updateStatus,
);

export default router;
