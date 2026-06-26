import { Router } from 'express';
import * as roleController from '../controllers/role.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  createRoleValidation,
  roleIdParam,
  updateRolePermissionsValidation,
} from '../validations/role.validation';
import { Role } from '../types';

const router = Router();

router.get('/', authenticate, authorize(Role.OWNER, Role.MANAGER), roleController.getRoles);

router.get(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.MANAGER),
  roleIdParam,
  validate,
  roleController.getRoleById,
);

router.get(
  '/:id/permissions',
  authenticate,
  authorize(Role.OWNER, Role.MANAGER),
  roleIdParam,
  validate,
  roleController.getRolePermissions,
);

router.patch(
  '/:id/permissions',
  authenticate,
  authorize(Role.OWNER),
  [...roleIdParam, ...updateRolePermissionsValidation],
  validate,
  roleController.updateRolePermissions,
);

router.post(
  '/',
  authenticate,
  authorize(Role.OWNER),
  createRoleValidation,
  validate,
  roleController.createRole,
);

router.delete(
  '/:id',
  authenticate,
  authorize(Role.OWNER),
  roleIdParam,
  validate,
  roleController.deleteRole,
);

export default router;
