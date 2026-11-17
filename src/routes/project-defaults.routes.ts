import { requireModuleOverride } from '../middlewares/permission.middleware';
import { Router } from 'express';
import * as projectDefaultsController from '../controllers/project-defaults.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import { updateProjectDefaultsValidation } from '../validations/project-defaults.validation';
import { Role } from '../types';

const router = Router();
router.use(authenticate, requireModuleOverride('SETTINGS'));

router.get(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  projectDefaultsController.getDefaults,
);

router.patch(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  updateProjectDefaultsValidation,
  validate,
  projectDefaultsController.updateDefaults,
);

export default router;
