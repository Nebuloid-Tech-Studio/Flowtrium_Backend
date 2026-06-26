import { Router } from 'express';
import * as userController from '../controllers/user.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { Role } from '../types';

const router = Router();

router.get('/', authenticate, authorize(Role.OWNER, Role.MANAGER), userController.getUsers);
router.get('/:id', authenticate, authorize(Role.OWNER, Role.MANAGER), userController.getUserById);

export default router;
