import { Response, NextFunction } from 'express';
import * as userService from '../services/user.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function getUsers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search, roleId, departmentId, status } = req.query;
    const result = await userService.getUsers(req.user!.orgId, req.user!.role, {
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
    const user = await userService.getUserById(req.user!.orgId, req.user!.role, id);
    sendSuccess(res, user, 'User fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function getAssignableUsers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const users = await userService.getAssignableUsers(req.user!.orgId, req.user!.userId, req.user!.role);
    sendSuccess(res, users, 'Assignable users fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function updateUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    const { name, email, phoneNumber, password, roleId, departmentId, designation, employeeCode, status, skills } = req.body;
    const user = await userService.updateUser(req.user!.orgId, id, {
      name,
      email,
      phoneNumber,
      password,
      roleId,
      departmentId: departmentId !== undefined ? departmentId : undefined,
      designation,
      skills,
      employeeCode,
      status,
    }, req.user!.userId);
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
    if (err instanceof Error && (err.message === 'Role not found' || err.message === 'Department not found in your organization' || err.message === 'Employee code already exists in your organization' || err.message === 'You cannot change your own role' || err.message === "The Owner's role cannot be changed" || err.message === 'Nobody can be made Owner from this screen')) {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function deleteUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    await userService.deleteUser(req.user!.orgId, id, req.user!.userId, req.user!.role);
    sendSuccess(res, null, 'User deleted successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && (err.message === 'Cannot delete yourself' || err.message === 'You cannot manage this user')) {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}

export async function sendPasswordReset(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    const result = await userService.sendUserPasswordReset(req.user!.orgId, id, req.user!.userId, req.user!.role);
    sendSuccess(res, result, `Password reset link sent to ${result.email}`);
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && (err.message === 'You cannot manage this user' || err.message === 'Use your profile to change your own password')) {
      sendError(res, err.message, 403);
      return;
    }
    if (err instanceof Error && err.message === 'This account is deactivated or scheduled for deletion') {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && err.message.startsWith('The reset email could not be sent')) {
      sendError(res, err.message, 502);
      return;
    }
    next(err);
  }
}

export async function getRoleOptions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    sendSuccess(res, { roles: await userService.getRoleOptions(req.user!.orgId) }, 'Role options fetched');
  } catch (err) {
    next(err);
  }
}
