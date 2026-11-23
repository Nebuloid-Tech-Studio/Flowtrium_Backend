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
import calendarRoutes from './calendar.routes';
import searchRoutes from './search.routes';
import teamCapacityRoutes from './team-capacity.routes';
import preferencesRoutes from './preferences.routes';
import taskStatusRoutes from './task-status.routes';
import attendanceRoutes from './attendance.routes';
import deviceAgentRoutes from './device-agent.routes';
import workzenRoutes, { workzenWebhookRouter } from './workzen.routes';
import { organizationEntitlementRouter } from './organization-entitlement.routes';
import { adminUpgradeRouter, organizationUpgradeRouter } from './upgrade-request.routes';



const router = Router();

router.use('/auth', authRoutes);
router.use('/attendance', attendanceRoutes);
router.use('/device-agents', deviceAgentRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/users', userRoutes);
router.use('/projects', projectRoutes);
// Mounted before /organization: its router authenticates every request, which would block Google's
// browser redirect to the public callback routes.
router.use('/organization/google-drive', googleDriveRoutes);
router.use('/organization/google-chat', googleChatRoutes);
router.use('/organization/google-calendar', googleCalendarRoutes);
// WorkZen: before /organization for the same reason as the Google routes above.
router.use('/organization/workzen', workzenRoutes);
router.use('/integrations/workzen', workzenWebhookRouter);
// Read-only entitlement answer for the caller's own organization (GET /organization/entitlements/WORKZEN). Before
// /organization for the same reason as the WorkZen routes. It authenticates only its own route, and anything it does
// not match falls through to the organization router unchanged.
router.use('/organization', organizationEntitlementRouter);
// Upgrade requests (tenant): the Owner submits, any member reads the state. Before /organization for the same reason.
router.use('/organization', organizationUpgradeRouter);
router.use('/organization', organizationRoutes);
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
// Upgrade-request review (Super Admin only). After adminRoutes, which already requires authenticate + SUPER_ADMIN.
router.use('/admin', adminUpgradeRouter);
router.use('/closure', closureRoutes);
router.use('/invitations', invitationRoutes);
router.use('/activity-logs', activityLogRoutes);
router.use('/reports', reportRoutes);
router.use('/notifications', notificationRoutes);
router.use('/calendar', calendarRoutes);
router.use('/search', searchRoutes);
router.use('/teams', teamCapacityRoutes);
router.use('/preferences', preferencesRoutes);
router.use('/task-statuses', taskStatusRoutes);
router.use('/', taskRoutes);

export default router;
