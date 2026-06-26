import { Router } from 'express';
import authRoutes from './auth.routes';
import dashboardRoutes from './dashboard.routes';
import userRoutes from './user.routes';
import projectRoutes from './project.routes';
import organizationRoutes from './organization.routes';
import roleRoutes from './role.routes';

const router = Router();

router.use('/auth', authRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/users', userRoutes);
router.use('/projects', projectRoutes);
router.use('/organization', organizationRoutes);
router.use('/roles', roleRoutes);

export default router;
