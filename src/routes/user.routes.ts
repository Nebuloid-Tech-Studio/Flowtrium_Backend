import { requirePermissionOverride, requirePermission } from '../middlewares/permission.middleware';
import { Router } from 'express';
import { body } from 'express-validator';
import * as userPermissions from '../controllers/user-permissions.controller';
import * as userController from '../controllers/user.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  updateUserValidation,
  userIdParam,
  listUsersValidation,
} from '../validations/user.validation';
import { AccessLevel, Role } from '../types';
import { rateLimit } from '../middlewares/rate-limit.middleware';

const resetLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many password resets sent. Please try again later.',
});

const router = Router();

router.get('/:id/permissions', authenticate, authorize(Role.OWNER), userIdParam, validate, userPermissions.get);
router.patch('/:id/permissions', authenticate, authorize(Role.OWNER), [
  ...userIdParam,
  body('roleId').isInt({ min: 1 }).toInt(),
  body('permissions').isArray().bail().custom((items) => {
    const ids = items.map((item: { permissionId?: unknown }) => String(item?.permissionId));
    return new Set(ids).size === ids.length;
  }).withMessage('Each permission may appear only once'),
  body('permissions.*.permissionId').isInt({ min: 1 }).toInt(),
  body('permissions.*.accessLevel').custom((value) => value === null || Object.values(AccessLevel).includes(value)),
], validate, userPermissions.update);

router.get(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.MANAGER),
  listUsersValidation,
  validate,
  requirePermission('VIEW_USERS'),
  userController.getUsers,
);
router.get('/assignable', authenticate, userController.getAssignableUsers);
router.get('/role-options', authenticate, authorize(Role.OWNER, Role.MANAGER), userController.getRoleOptions);

router.get(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.MANAGER),
  userIdParam,
  validate,
  requirePermission('VIEW_USERS'),
  userController.getUserById,
);

router.patch(
  '/:id',
  authenticate,
  authorize(Role.OWNER),
  [...userIdParam, ...updateUserValidation],
  validate,
  requirePermissionOverride('EDIT_USERS', AccessLevel.CREATE_UPDATE),
  userController.updateUser,
);

// Who may act on whom is decided in the service: Owners manage Managers and staff,
// Managers manage staff only.
router.delete(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.MANAGER),
  userIdParam,
  validate,
  requirePermissionOverride('DELETE_USERS', AccessLevel.FULL),
  userController.deleteUser,
);

router.post(
  '/:id/password-reset',
  authenticate,
  authorize(Role.OWNER, Role.MANAGER),
  resetLimit,
  userIdParam,
  validate,
  userController.sendPasswordReset,
);

export default router;
