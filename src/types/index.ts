import { Request } from 'express';

export enum Role {
  SUPER_ADMIN = 'SUPERADMIN',
  OWNER = 'OWNER',
  ADMIN = 'ADMIN',
  MANAGER = 'MANAGER',
  EMPLOYEE = 'EMPLOYEE',
}

export enum UserStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
}

export enum DepartmentStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  ARCHIVED = 'ARCHIVED',
}

export enum AccessLevel {
  NONE = 'NONE',
  VIEW = 'VIEW',
  CREATE_UPDATE = 'CREATE_UPDATE',
  FULL = 'FULL',
}

export interface JwtPayload {
  userId: number;
  email: string;
  role: Role;
  orgId: string;
  /** Set on limited tokens that only allow downloading or deleting data awaiting deletion. */
  scope?: 'closure';
}

export type ClosureScope = 'organization' | 'user';

export interface AuthRequest extends Request {
  user?: JwtPayload;
  agent?: { id: string; organizationId: string };
  permissionsMap?: Map<string, AccessLevel>;
  permissionOverridesMap?: Map<string, AccessLevel>;
  closureScope?: ClosureScope;
}

export interface PaginationQuery {
  page?: number;
  limit?: number;
  search?: string;
}

export interface UserQuery extends PaginationQuery {
  roleId?: number;
  departmentId?: number;
  status?: string;
}

export interface SignupBody {
  name: string;
  phoneNumber: string;
  email: string;
  password: string;
  companyName: string;
  businessAddress: string;
}

export interface SigninBody {
  email: string;
  password: string;
}

export interface TokenResponse {
  accessToken: string;
  refreshToken: string;
}

export enum ProjectStatus {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  ON_HOLD = 'ON_HOLD',
  DELAYED = 'DELAYED',
  COMPLETED = 'COMPLETED',
  ARCHIVED = 'ARCHIVED',
}

export enum ProjectPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  URGENT = 'URGENT',
}

export enum ProjectVisibility {
  PRIVATE = 'PRIVATE',
  TEAM = 'TEAM',
  ORGANIZATION = 'ORGANIZATION',
}

export enum ProjectApprovalState {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  NOT_REQUIRED = 'NOT_REQUIRED',
}

export enum DayOfWeek {
  MONDAY = 'MONDAY',
  TUESDAY = 'TUESDAY',
  WEDNESDAY = 'WEDNESDAY',
  THURSDAY = 'THURSDAY',
  FRIDAY = 'FRIDAY',
  SATURDAY = 'SATURDAY',
  SUNDAY = 'SUNDAY',
}

export enum ShiftType {
  MORNING = 'MORNING',
  AFTERNOON = 'AFTERNOON',
  EVENING = 'EVENING',
  NIGHT = 'NIGHT',
  CUSTOM = 'CUSTOM',
}

export enum HolidayType {
  GAZETTED = 'GAZETTED',
  PUBLIC = 'PUBLIC',
  OPTIONAL = 'OPTIONAL',
  COMPANY = 'COMPANY',
}

export enum TemplateCategory {
  WEB_DEVELOPMENT = 'WEB_DEVELOPMENT',
  MOBILE_APP = 'MOBILE_APP',
  MARKETING = 'MARKETING',
  UI_UX = 'UI_UX',
  CUSTOM = 'CUSTOM',
}

export enum TemplateDefaultStatus {
  ON_TRACK = 'ON_TRACK',
  AT_RISK = 'AT_RISK',
  ON_HOLD = 'ON_HOLD',
}

export enum TemplateTaskPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  URGENT = 'URGENT',
}

export enum TaskPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  URGENT = 'URGENT',
}

export enum TaskType {
  TASK = 'TASK',
  SUBTASK = 'SUBTASK',
}

export enum AttachmentType {
  FILE = 'FILE',
  DESIGN = 'DESIGN',
  LINK = 'LINK',
}

export enum DeliverableApprovalState {
  DRAFT = 'DRAFT',
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  CHANGES_REQUESTED = 'CHANGES_REQUESTED',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export enum TaskActivityAction {
  CREATED = 'CREATED',
  UPDATED = 'UPDATED',
  STATUS_CHANGED = 'STATUS_CHANGED',
  ASSIGNED = 'ASSIGNED',
  COMMENT_ADDED = 'COMMENT_ADDED',
  ATTACHMENT_UPLOADED = 'ATTACHMENT_UPLOADED',
  SUBTASK_CREATED = 'SUBTASK_CREATED',
  SUBTASK_COMPLETED = 'SUBTASK_COMPLETED',
  OWNER_CHANGED = 'OWNER_CHANGED',
  PRIORITY_CHANGED = 'PRIORITY_CHANGED',
  COMPLETED = 'COMPLETED',
  DELIVERABLE_UPLOADED = 'DELIVERABLE_UPLOADED',
  DELIVERABLE_SUBMITTED = 'DELIVERABLE_SUBMITTED',
  DELIVERABLE_APPROVED = 'DELIVERABLE_APPROVED',
  DELIVERABLE_REJECTED = 'DELIVERABLE_REJECTED',
  DELIVERABLE_CHANGES_REQUESTED = 'DELIVERABLE_CHANGES_REQUESTED',
  DELIVERABLE_ANNOTATION_CREATED = 'DELIVERABLE_ANNOTATION_CREATED',
}

export { ProjectVisibility as DefaultProjectVisibility };

export enum IntegrationProvider {
  GOOGLE_DRIVE = 'GOOGLE_DRIVE',
  GOOGLE_CHAT = 'GOOGLE_CHAT',
  GOOGLE_CALENDAR = 'GOOGLE_CALENDAR',
}

export enum IntegrationStatus {
  PENDING = 'PENDING',
  CONNECTED = 'CONNECTED',
  DISCONNECTED = 'DISCONNECTED',
  ERROR = 'ERROR',
}

export enum DriveType {
  MY_DRIVE = 'MY_DRIVE',
  SHARED_DRIVE = 'SHARED_DRIVE',
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
  errors?: string[];
}
