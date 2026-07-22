import { Response, NextFunction } from 'express';
import * as userService from '../services/user.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function getUsers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search, roleId, departmentId, status } = req.query;
    const result = await userService.getUsers(req.user!.orgId, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      search: search as string | undefined,
      roleId: roleId ? Number(roleId) : undefined,
      departmentId: departmentId ? Number(departmentId) : undefined,
      status: status as string | undefined,
    });
    sendSuccess(res, result, 'Users fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getUserById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    const user = await userService.getUserById(req.user!.orgId, id);
    sendSuccess(res, user, 'User fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function createUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { firstName, lastName, email, phoneNumber, roleId, departmentId, designation, skills } = req.body;
    const user = await userService.createUser(req.user!.orgId, req.user!.userId, {
      firstName,
      lastName,
      email,
      phoneNumber,
      roleId,
      departmentId: departmentId ?? null,
      designation,
      skills,
    });
    sendSuccess(res, user, 'User created successfully', 201);
  } catch (err) {
    if (err instanceof Error && (err.message === 'Email already registered' || err.message === 'Phone number already registered')) {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && err.message === 'Role not found in your organization') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && (err.message === 'Department not found in your organization' || err.message === 'Employee code already exists in your organization')) {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function updateUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    const { name, email, phoneNumber, password, roleId, departmentId, designation, employeeCode, status } = req.body;
    const user = await userService.updateUser(req.user!.orgId, id, {
      name,
      email,
      phoneNumber,
      password,
      roleId,
      departmentId: departmentId !== undefined ? departmentId : undefined,
      designation,
      employeeCode,
      status,
    });
    sendSuccess(res, user, 'User updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && (err.message === 'Email already registered' || err.message === 'Phone number already registered')) {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && (err.message === 'Role not found' || err.message === 'Department not found in your organization' || err.message === 'Employee code already exists in your organization')) {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function deleteUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    await userService.deleteUser(req.user!.orgId, id, req.user!.userId);
    sendSuccess(res, null, 'User deleted successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && (err.message === 'Cannot delete yourself' || err.message === 'Cannot delete the last Owner in the organization')) {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}
