import { Router } from 'express';
import * as adminController from '../controllers/admin.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { Role } from '../types';

const router = Router();

router.use(authenticate, authorize(Role.SUPER_ADMIN));

router.get('/organizations', adminController.getOrganizations);
router.get('/users', adminController.getUsers);

export default router;
