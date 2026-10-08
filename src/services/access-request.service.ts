import { Op, Transaction } from 'sequelize';
import { AccessRequest } from '../models/access-request.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { OrganizationSetting } from '../models/organization.model';
import sequelize from '../config/database';
import { createDefaultDepartments } from './department.service';
import { createDefaultTaskStatuses } from './task-status.service';
import { ProjectStatus } from '../models/project-status.model';
import { OrganizationApprovalWorkflow } from '../models/organization-approval-workflow.model';
import { OrganizationProjectDefault } from '../models/organization-project-default.model';

export class AccessRequestError extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
  }
}

export async function createAccessRequest(
  firstName: string,
  lastName: string,
  phoneNumber: string,
  email: string,
  requestedRole: string,
  companyName?: string,
): Promise<AccessRequest> {
  const existingUser = await User.findOne({
    where: { [Op.or]: [{ email }, { phoneNumber }] },
  });
  if (existingUser) {
    throw new AccessRequestError(
      existingUser.email === email ? 'Email already registered' : 'Phone number already registered',
      409,
    );
  }

  const existingRequest = await AccessRequest.findOne({
    where: { [Op.or]: [{ email }, { phoneNumber }] },
  });

  if (existingRequest && existingRequest.status !== 'REJECTED') {
    throw new AccessRequestError(
      existingRequest.status === 'PENDING'
        ? 'An access request for this email or phone is already pending'
        : 'Email already registered',
      409,
    );
  }

  const values = {
    firstName,
    lastName,
    phoneNumber,
    email,
    requestedRole,
    companyName: companyName || null,
    status: 'PENDING',
    approvedBy: null,
    approvedAt: null,
    rejectionReason: null,
  };

  // A previously rejected request is reopened instead of inserting a duplicate row.
  if (existingRequest) {
    return existingRequest.update(values);
  }
  return AccessRequest.create(values);
}

export async function getAccessRequests(status?: string) {
  return AccessRequest.findAll({
    where: status ? { status } : {},
    order: [['createdAt', 'DESC']],
  });
}

export async function getAccessRequestById(requestId: number): Promise<AccessRequest | null> {
  return AccessRequest.findByPk(requestId);
}

export async function rejectAccessRequest(requestId: number, rejectionReason: string) {
  const request = await AccessRequest.findByPk(requestId);
  if (!request) {
    throw new AccessRequestError('Request not found', 404);
  }
  if (request.status !== 'PENDING') {
    throw new AccessRequestError(`Request is already ${request.status.toLowerCase()}`, 409);
  }

  await request.update({ status: 'REJECTED', rejectionReason });
  return request;
}

export async function approveAccessRequest(requestId: number, approvedBy: number): Promise<User> {
  // A token can outlive its user (e.g. after a database reset), so verify the approver still exists.
  const approver = await User.findByPk(approvedBy, { attributes: ['id'] });
  if (!approver) {
    throw new AccessRequestError('Your session is no longer valid. Please sign in again.', 401);
  }

  const request = await AccessRequest.findByPk(requestId);
  if (!request) {
    throw new AccessRequestError('Request not found', 404);
  }
  if (request.status !== 'PENDING') {
    throw new AccessRequestError(`Request is already ${request.status.toLowerCase()}`, 409);
  }
  if (request.requestedRole !== 'Owner' && !request.organizationId) {
    throw new AccessRequestError(
      `${request.requestedRole} requests must be linked to an organization before approval`,
      400,
    );
  }

  const existingUser = await User.findOne({
    where: { [Op.or]: [{ email: request.email }, { phoneNumber: request.phoneNumber }] },
  });
  if (existingUser) {
    throw new AccessRequestError('A user with this email or phone number already exists', 409);
  }

  return sequelize.transaction(async (t) => {
    const user = await createUserFromRequest(request, t);
    await request.update(
      { status: 'APPROVED', approvedBy, approvedAt: new Date(), organizationId: user.organizationId },
      { transaction: t },
    );
    return user;
  });
}

async function createUserFromRequest(request: AccessRequest, t: Transaction): Promise<User> {
  const isOwner = request.requestedRole === 'Owner';

  const role = await Role.findOne({
    where: { name: request.requestedRole, isSystem: true },
    transaction: t,
  });
  if (!role) {
    throw new AccessRequestError(`${request.requestedRole} role not found`, 500);
  }

  let organizationId = request.organizationId as string;
  if (isOwner) {
    const organization = await OrganizationSetting.create(
      { companyName: request.companyName || 'Company', businessAddress: 'Not provided' },
      { transaction: t },
    );
    organizationId = organization.id;
    await createDefaultDepartments(organizationId, t);
  }

  const user = await User.create(
    {
      firstName: request.firstName,
      lastName: request.lastName,
      name: `${request.firstName} ${request.lastName}`.trim(),
      phoneNumber: request.phoneNumber,
      email: request.email,
      password: null,
      organizationId,
      roleId: role.id,
      status: 'ACTIVE',
    },
    { transaction: t },
  );

  if (isOwner) {
    await createOrganizationDefaults(organizationId, user.id, t);
  }

  return user;
}

async function createOrganizationDefaults(organizationId: string, userId: number, t: Transaction): Promise<void> {
  const defaultStatuses = [
    { name: 'Planning', description: 'Initial planning', color: '#3B82F6', sortOrder: 1, isDefault: true, isCompleted: false },
    { name: 'In Progress', description: 'Actively being worked on', color: '#F97316', sortOrder: 2, isDefault: false, isCompleted: false },
    { name: 'Review', description: 'Under review', color: '#8B5CF6', sortOrder: 3, isDefault: false, isCompleted: false },
    { name: 'On Hold', description: 'Paused or blocked', color: '#EF4444', sortOrder: 4, isDefault: false, isCompleted: false },
    { name: 'Completed', description: 'Work completed', color: '#22C55E', sortOrder: 5, isDefault: false, isCompleted: true },
    { name: 'Archived', description: 'No longer active', color: '#6B7280', sortOrder: 6, isDefault: false, isCompleted: false },
  ];

  for (const status of defaultStatuses) {
    await ProjectStatus.create({ ...status, organizationId, createdBy: userId }, { transaction: t });
  }

  await createDefaultTaskStatuses(organizationId, userId, t);
  await OrganizationApprovalWorkflow.create({ organizationId, createdBy: userId }, { transaction: t });
  await OrganizationProjectDefault.create(
    { organizationId, defaultProjectManagerId: userId, createdBy: userId },
    { transaction: t },
  );
}
