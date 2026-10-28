import { Router } from 'express';
import * as userController from '../controllers/user.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  updateUserValidation,
  userIdParam,
  listUsersValidation,
} from '../validations/user.validation';
import { Role } from '../types';
import { rateLimit } from '../middlewares/rate-limit.middleware';

const resetLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many password resets sent. Please try again later.',
});

const router = Router();

router.get(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.MANAGER),
  listUsersValidation,
  validate,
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
  userController.getUserById,
);

router.patch(
  '/:id',
  authenticate,
  authorize(Role.OWNER),
  [...userIdParam, ...updateUserValidation],
  validate,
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
