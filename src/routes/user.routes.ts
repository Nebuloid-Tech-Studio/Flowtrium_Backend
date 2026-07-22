import { Router } from 'express';
import * as userController from '../controllers/user.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  createUserValidation,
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

router.get(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.MANAGER),
  userIdParam,
  validate,
  userController.getUserById,
);

router.post(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  createUserValidation,
  validate,
  userController.createUser,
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
