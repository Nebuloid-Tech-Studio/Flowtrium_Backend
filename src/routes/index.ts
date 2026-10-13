import { Router } from 'express';
import accessRequestRoutes from './access-request.routes';
import adminRoutes from './admin.routes';
import closureRoutes from './closure.routes';
import invitationRoutes from './invitation.routes';
import authRoutes from './auth.routes';
import dashboardRoutes from './dashboard.routes';
import userRoutes from './user.routes';
import projectRoutes from './project.routes';
import organizationRoutes from './organization.routes';
import roleRoutes from './role.routes';
import departmentRoutes from './department.routes';
import projectTemplateRoutes from './project-template.routes';
import projectStatusRoutes from './project-status.routes';
import approvalWorkflowRoutes from './approval-workflow.routes';
import projectDefaultsRoutes from './project-defaults.routes';
import approvalsRoutes from './approvals.routes';
import taskRoutes from './task.routes';
import filesAssetsRoutes from './files-assets.routes';
import googleDriveRoutes from './google-drive.routes';
import googleChatRoutes from './google-chat.routes';
import googleCalendarRoutes from './google-calendar.routes';
import activityLogRoutes from './activity-log.routes';
import reportRoutes from './report.routes';
import notificationRoutes from './notification.routes';



const router = Router();

router.use('/auth', authRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/users', userRoutes);
router.use('/projects', projectRoutes);
router.use('/organization', organizationRoutes);
router.use('/organization/google-drive', googleDriveRoutes);
router.use('/organization/google-chat', googleChatRoutes);
router.use('/organization/google-calendar', googleCalendarRoutes);
router.use('/roles', roleRoutes);
router.use('/departments', departmentRoutes);
router.use('/project-templates', projectTemplateRoutes);
router.use('/project-statuses', projectStatusRoutes);
router.use('/approval-workflow', approvalWorkflowRoutes);
router.use('/project-defaults', projectDefaultsRoutes);
router.use('/approvals', approvalsRoutes);
router.use('/files-assets', filesAssetsRoutes);
router.use('/access', accessRequestRoutes);
router.use('/admin', adminRoutes);
router.use('/closure', closureRoutes);
router.use('/invitations', invitationRoutes);
router.use('/activity-logs', activityLogRoutes);
router.use('/reports', reportRoutes);
router.use('/notifications', notificationRoutes);
router.use('/', taskRoutes);

export default router;
