import { Router } from 'express';
import * as adminController from '../controllers/admin.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { Role } from '../types';

const router = Router();

router.use(authenticate, authorize(Role.SUPER_ADMIN));

router.get('/organizations', adminController.getOrganizations);
router.patch('/organizations/:id/status', adminController.updateOrganizationStatus);
router.post('/organizations/:id/deletion', adminController.scheduleOrganizationDeletion);
router.delete('/organizations/:id/deletion', adminController.cancelOrganizationDeletion);
router.post('/organizations/:id/purge', adminController.purgeOrganization);
router.get('/organizations/:id/export', adminController.exportOrganization);

router.get('/users', adminController.getUsers);
router.patch('/users/:id/status', adminController.updateUserStatus);
router.post('/users/:id/password-reset', adminController.sendPasswordReset);
router.post('/users/:id/deletion', adminController.scheduleUserDeletion);
router.delete('/users/:id/deletion', adminController.cancelUserDeletion);
router.post('/users/:id/purge', adminController.purgeUser);
router.get('/users/:id/export', adminController.exportUser);

router.get('/audit-logs', adminController.getAuditLogs);

export default router;
