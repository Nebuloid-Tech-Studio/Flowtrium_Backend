import { Response, NextFunction } from 'express';
import * as roleService from '../services/role.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';
import { OrganizationSetting } from '../models/organization.model';

async function resolveOrgId(req: AuthRequest): Promise<string> {
  if (req.user!.orgId) {
    return req.user!.orgId;
  }
  const org = await OrganizationSetting.findOne({ attributes: ['id'] });
  if (!org) {
    throw new Error('Organization not configured');
  }
  return org.id;
}

export async function getRoles(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const roles = await roleService.getRoles(req.user!.orgId);
    sendSuccess(res, roles, 'Roles fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getRoleById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const role = await roleService.getRoleById(req.params.id as unknown as number, req.user!.orgId);
    sendSuccess(res, role, 'Role fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Role not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function getRolePermissions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await roleService.getRolePermissions(req.params.id as unknown as number, req.user!.orgId);
    sendSuccess(res, result, 'Role permissions fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Role not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function createRole(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { name, description } = req.body;
    const orgId = await resolveOrgId(req);
    const role = await roleService.createRole({ name, description }, orgId);
    sendSuccess(res, role, 'Role created successfully', 201);
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization not configured') {
      sendError(res, err.message, 500);
      return;
    }
    if (err instanceof Error && (err.message === 'This role name is reserved' || err.message === 'A role with this name already exists')) {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}

export async function updateRolePermissions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { permissions } = req.body;
    await roleService.updateRolePermissions(req.params.id as unknown as number, req.user!.orgId, permissions);
    sendSuccess(res, null, 'Role permissions updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Role not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Cannot modify permissions of a system role') {
      sendError(res, err.message, 403);
      return;
    }
    if (err instanceof Error && err.message?.startsWith('Invalid permission IDs')) {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function deleteRole(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await roleService.deleteRole(req.params.id as unknown as number, req.user!.orgId);
    sendSuccess(res, null, 'Role deleted successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Role not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Cannot delete a system role') {
      sendError(res, err.message, 403);
      return;
    }
    if (err instanceof Error && (err.message === 'This role is still assigned to users' || err.message === 'This role has pending invitations. Cancel them first.')) {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}
