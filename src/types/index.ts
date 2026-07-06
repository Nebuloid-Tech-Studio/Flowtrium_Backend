import { Request } from 'express';

export enum Role {
  OWNER = 'OWNER',
  MANAGER = 'MANAGER',
  EMPLOYEE = 'EMPLOYEE',
}

export enum UserStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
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
}

export interface AuthRequest extends Request {
  user?: JwtPayload;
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
  ACTIVE = 'ACTIVE',
  ON_HOLD = 'ON_HOLD',
  DELAYED = 'DELAYED',
  COMPLETED = 'COMPLETED',
}

export enum ProjectPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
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

export interface ApiResponse<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
  errors?: string[];
}
