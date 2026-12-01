import { Sequelize } from 'sequelize-typescript';
import { User } from '../models/user.model';
import { AccessRequest } from '../models/access-request.model';
import { Project } from '../models/project.model';
import { OrganizationSetting } from '../models/organization.model';
import { OrganizationWorkingSchedule } from '../models/organization-working-schedule.model';
import { OrganizationNonWorkingDay } from '../models/organization-non-working-day.model';
import { OrganizationHoliday } from '../models/organization-holiday.model';
import { Role } from '../models/role.model';
import { Module } from '../models/module.model';
import { Permission } from '../models/permission.model';
import { RolePermission } from '../models/role-permission.model';
import { OrganizationRolePermission, UserPermissionOverride } from '../models/permission-override.model';
import { Department } from '../models/department.model';
import { ProjectTemplate } from '../models/project-template.model';
import { ProjectTemplateTask } from '../models/project-template-task.model';
import { ProjectStatus } from '../models/project-status.model';
import { OrganizationApprovalWorkflow } from '../models/organization-approval-workflow.model';
import { OrganizationProjectDefault } from '../models/organization-project-default.model';
import { TaskStatus } from '../models/task-status.model';
import { Task } from '../models/task.model';
import { ProjectMember } from '../models/project-member.model';
import { TaskMember } from '../models/task-member.model';
import { TaskComment } from '../models/task-comment.model';
import { TaskAttachment } from '../models/task-attachment.model';
import { ProjectAttachment } from '../models/project-attachment.model';
import { ProjectFileFolder } from '../models/project-file-folder.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { DesignRevisionSubtask } from '../models/design-revision-subtask.model';
import { DeliverableVersionAnnotation } from '../models/task-deliverable-annotation.model';
import { OrganizationIntegration } from '../models/organization-integration.model';
import { OrganizationChatSpace } from '../models/organization-chat-space.model';
import { UserGoogleChatCredential } from '../models/user-google-chat-credential.model';
import { UserGoogleCalendarCredential } from '../models/user-google-calendar-credential.model';
import { AdminAuditLog } from '../models/admin-audit-log.model';
import { OrganizationEntitlement } from '../models/organization-entitlement.model';
import { OrganizationUpgradeRequest } from '../models/organization-upgrade-request.model';
import { Invitation } from '../models/invitation.model';
import { ChatDirectConversation } from '../models/chat-direct-conversation.model';
import { ChatSpace } from '../models/chat-space.model';
import { ChatSpaceInvite } from '../models/chat-space-invite.model';
import { ChatRead } from '../models/chat-read.model';
import { ProjectMilestone } from '../models/project-milestone.model';
import { ActivityEvent } from '../models/activity-event.model';
import { UserCapacity } from '../models/user-capacity.model';
import { UserPreference } from '../models/user-preference.model';
import { Notification } from '../models/notification.model';
import { DeviceAgent } from '../models/device-agent.model';
import { AttendanceSession } from '../models/attendance-session.model';
import { AttendanceBreak } from '../models/attendance-break.model';
import { ProjectCoManager } from '../models/project-co-manager.model';
import { ProjectDeletionRequest } from '../models/project-deletion-request.model';
import { TaskIntegration } from '../models/task-integration.model';
import { DesignFileExpiration } from '../models/design-file-expiration.model';
import { WorkzenConnection } from '../models/workzen-connection.model';
import { WorkzenOAuthState } from '../models/workzen-oauth-state.model';
import { WorkzenEmployeeMapping } from '../models/workzen-employee-mapping.model';
import { WorkzenWebhookSubscription } from '../models/workzen-webhook-subscription.model';
import { WorkzenWebhookEvent } from '../models/workzen-webhook-event.model';
import { WorkzenViewerLink } from '../models/workzen-viewer-link.model';
import { WorkzenLiveSession } from '../models/workzen-live-session.model';

const sequelize = new Sequelize({
  dialect: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 5432,
  database: process.env.DB_NAME || 'flowtrium',
  username: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  models: [WorkzenConnection, WorkzenViewerLink, WorkzenLiveSession, WorkzenOAuthState, WorkzenEmployeeMapping, WorkzenWebhookSubscription, WorkzenWebhookEvent, DeviceAgent, AttendanceSession, AttendanceBreak, ProjectCoManager, ProjectDeletionRequest, TaskIntegration, DesignFileExpiration, OrganizationRolePermission, UserPermissionOverride, User, Project, AccessRequest, OrganizationSetting, OrganizationWorkingSchedule, OrganizationNonWorkingDay, OrganizationHoliday, Role, Module, Permission, RolePermission, Department, ProjectTemplate, ProjectTemplateTask, ProjectStatus, OrganizationApprovalWorkflow,            OrganizationProjectDefault, TaskStatus, Task,
           ProjectMember, TaskMember, TaskComment, TaskAttachment, TaskActivityLog,
           TaskDeliverable, TaskDeliverableVersion, DesignRevisionSubtask, DeliverableVersionAnnotation, OrganizationIntegration, OrganizationChatSpace, UserGoogleChatCredential, UserGoogleCalendarCredential, AdminAuditLog, OrganizationEntitlement, OrganizationUpgradeRequest, Invitation, ChatDirectConversation, ChatSpace, ChatSpaceInvite, ChatRead, Notification, ProjectMilestone, ActivityEvent, UserCapacity, UserPreference, ProjectAttachment, ProjectFileFolder],
  logging: process.env.NODE_ENV === 'development' ? console.log : false,
  pool: {
    max: 10,
    min: 1,
    acquire: 30000,
    idle: 10000,
  },
});

export default sequelize;
