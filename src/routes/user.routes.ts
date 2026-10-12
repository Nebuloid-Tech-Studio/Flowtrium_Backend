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

router.delete(
  '/:id',
  authenticate,
  authorize(Role.OWNER),
  userIdParam,
  validate,
  userController.deleteUser,
);

export default router;
