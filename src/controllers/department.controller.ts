import { Response, NextFunction } from 'express';
import * as departmentService from '../services/department.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function getDepartments(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search, status } = req.query;
    const result = await departmentService.getDepartments(req.user!.orgId, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      search: search as string | undefined,
      status: status as string | undefined,
    });
    sendSuccess(res, result, 'Departments fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getDepartmentById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    const department = await departmentService.getDepartmentById(req.user!.orgId, id);
    sendSuccess(res, department, 'Department fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Department not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function getDepartmentOptions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const options = await departmentService.getDepartmentOptions(req.user!.orgId);
    sendSuccess(res, options, 'Department options fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getAvailableUsers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const users = await departmentService.getAvailableUsers(req.user!.orgId);
    sendSuccess(res, users, 'Available users fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function createDepartment(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { name, code, description, headOfDepartmentId, parentDepartmentId, status, designations } = req.body;
    const department = await departmentService.createDepartment(req.user!.orgId, req.user!.userId, {
      name,
      code,
      description,
      headOfDepartmentId: headOfDepartmentId ?? null,
      parentDepartmentId: parentDepartmentId ?? null,
      status,
      designations,
    });
    sendSuccess(res, department, 'Department created successfully', 201);
  } catch (err) {
    if (err instanceof Error && err.message === 'Department with this name already exists in your organization') {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && err.message === 'Department with this code already exists in your organization') {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && err.message === 'Department head not found in your organization') {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function updateDepartment(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    const { name, code, description, headOfDepartmentId, parentDepartmentId, status, designations } = req.body;
    const department = await departmentService.updateDepartment(req.user!.orgId, id, {
      name,
      code,
      description: description !== undefined ? description : undefined,
      headOfDepartmentId: headOfDepartmentId !== undefined ? headOfDepartmentId : undefined,
      parentDepartmentId: parentDepartmentId !== undefined ? parentDepartmentId : undefined,
      status,
      designations,
    });
    sendSuccess(res, department, 'Department updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Department not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Department with this name already exists in your organization') {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && err.message === 'Department with this code already exists in your organization') {
      sendError(res, err.message, 409);
      return;
    }
    if (err instanceof Error && err.message === 'Department head not found in your organization') {
      sendError(res, err.message, 422);
      return;
    }
    if (err instanceof Error && err.message === 'Department head must be a member of the department') {
      sendError(res, err.message, 422);
      return;
    }
    if (err instanceof Error && err.message === 'A department cannot be its own parent') {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function addDepartmentMembers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    const { userIds } = req.body;
    const result = await departmentService.addDepartmentMembers(req.user!.orgId, id, userIds);
    sendSuccess(res, result, 'Department members added successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Department not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Some users not found in your organization') {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function removeDepartmentMember(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    const userId = Number(req.params.userId);
    await departmentService.removeDepartmentMember(req.user!.orgId, id, userId);
    sendSuccess(res, null, 'Department member removed successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Department not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'User not found in your organization') {
      sendError(res, err.message, 422);
      return;
    }
    if (err instanceof Error && err.message === 'User is not a member of this department') {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function getDepartmentHeadCandidates(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const departmentId = req.query.departmentId ? Number(req.query.departmentId) : null;
    const users = await departmentService.getDepartmentHeadCandidates(req.user!.orgId, departmentId);
    sendSuccess(res, users, 'Head candidates fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function deleteDepartment(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = Number(req.params.id);
    await departmentService.deleteDepartment(req.user!.orgId, id);
    sendSuccess(res, null, 'Department deleted successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Department not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Department has assigned users') {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}
