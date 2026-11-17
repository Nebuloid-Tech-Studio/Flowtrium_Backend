import { requireModuleOverride } from '../middlewares/permission.middleware';
import { Router } from 'express';
import * as projectTemplateController from '../controllers/project-template.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  createTemplateValidation,
  updateTemplateValidation,
  templateIdParam,
  listTemplatesValidation,
} from '../validations/project-template.validation';
import { Role } from '../types';

const router = Router();
router.use(authenticate, requireModuleOverride('SETTINGS'));

router.get(
  '/options',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  projectTemplateController.getTemplateOptions,
);

router.get(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  listTemplatesValidation,
  validate,
  projectTemplateController.getTemplates,
);

router.get(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  templateIdParam,
  validate,
  projectTemplateController.getTemplateById,
);

router.post(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  createTemplateValidation,
  validate,
  projectTemplateController.createTemplate,
);

router.patch(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  [...templateIdParam, ...updateTemplateValidation],
  validate,
  projectTemplateController.updateTemplate,
);

router.delete(
  '/:id',
  authenticate,
  authorize(Role.OWNER),
  templateIdParam,
  validate,
  projectTemplateController.deleteTemplate,
);

export default router;
