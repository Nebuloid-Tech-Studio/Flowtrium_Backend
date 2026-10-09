import { Request, Response, NextFunction } from 'express';
import * as adminService from '../services/admin.service';
import * as deletionService from '../services/deletion.service';
import { listAuditLogs, logAdminAction } from '../services/audit.service';
import { streamOrganizationExport, streamUserExport } from '../services/export.service';
import { AdminError, type AccountStatus } from '../services/admin.service';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof AdminError) {
    sendError(res, err.message, err.statusCode);
    return;
  }
  next(err);
}

function parseStatus(value: unknown): AccountStatus | null {
  return value === 'ACTIVE' || value === 'INACTIVE' ? value : null;
}

function parseUserId(value: string): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function parseOrganizationId(value: string): string | null {
  return UUID_PATTERN.test(value) ? value : null;
}

function parseConfirm(body: unknown): string | null {
  const value = (body as { confirm?: unknown } | undefined)?.confirm;
  return typeof value === 'string' && value.trim() ? value : null;
}

export async function getOrganizations(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    sendSuccess(res, await adminService.listOrganizations(), 'Organizations retrieved');
  } catch (err) {
    next(err);
  }
}

export async function getUsers(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    sendSuccess(res, await adminService.listUsers(), 'Users retrieved');
  } catch (err) {
    next(err);
  }
}

export async function getAuditLogs(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    sendSuccess(res, await listAuditLogs(), 'Activity logs retrieved');
  } catch (err) {
    next(err);
  }
}

export async function updateUserStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const userId = parseUserId(req.params.id as string);
  const status = parseStatus(req.body?.status);
  if (!userId || !status) {
    sendError(res, 'Invalid user id or status', 400);
    return;
  }
  try {
    const result = await adminService.setUserStatus(userId, status, req.user!.email);
    sendSuccess(res, result, status === 'ACTIVE' ? 'User activated' : 'User deactivated');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function updateOrganizationStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const organizationId = parseOrganizationId(req.params.id as string);
  const status = parseStatus(req.body?.status);
  if (!organizationId || !status) {
    sendError(res, 'Invalid organization id or status', 400);
    return;
  }
  try {
    const result = await adminService.setOrganizationStatus(organizationId, status, req.user!.email);
    sendSuccess(res, result, status === 'ACTIVE' ? 'Organization activated' : 'Organization deactivated');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function sendPasswordReset(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const userId = parseUserId(req.params.id as string);
  if (!userId) {
    sendError(res, 'Invalid user id', 400);
    return;
  }
  try {
    const result = await adminService.sendPasswordReset(userId, req.user!.email);
    sendSuccess(res, result, `Password reset link sent to ${result.email}`);
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function scheduleOrganizationDeletion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const organizationId = parseOrganizationId(req.params.id as string);
  if (!organizationId) {
    sendError(res, 'Invalid organization id', 400);
    return;
  }
  try {
    const result = await deletionService.scheduleOrganizationDeletion(organizationId, req.user!.email);
    sendSuccess(res, result, `Organization scheduled for deletion in ${deletionService.DELETION_GRACE_DAYS} days`);
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function cancelOrganizationDeletion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const organizationId = parseOrganizationId(req.params.id as string);
  if (!organizationId) {
    sendError(res, 'Invalid organization id', 400);
    return;
  }
  try {
    const result = await deletionService.cancelOrganizationDeletion(organizationId, req.user!.email);
    sendSuccess(res, result, 'Deletion cancelled');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function purgeOrganization(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const organizationId = parseOrganizationId(req.params.id as string);
  const confirm = parseConfirm(req.body);
  if (!organizationId || !confirm) {
    sendError(res, 'Type the organization name to confirm', 400);
    return;
  }
  try {
    const result = await deletionService.purgeOrganization(organizationId, req.user!.email, confirm);
    sendSuccess(res, result, 'Organization permanently deleted');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function scheduleUserDeletion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const userId = parseUserId(req.params.id as string);
  if (!userId) {
    sendError(res, 'Invalid user id', 400);
    return;
  }
  try {
    const result = await deletionService.scheduleUserDeletion(userId, req.user!.email);
    sendSuccess(res, result, `User scheduled for deletion in ${deletionService.DELETION_GRACE_DAYS} days`);
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function cancelUserDeletion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const userId = parseUserId(req.params.id as string);
  if (!userId) {
    sendError(res, 'Invalid user id', 400);
    return;
  }
  try {
    const result = await deletionService.cancelUserDeletion(userId, req.user!.email);
    sendSuccess(res, result, 'Deletion cancelled');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function purgeUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const userId = parseUserId(req.params.id as string);
  const confirm = parseConfirm(req.body);
  if (!userId || !confirm) {
    sendError(res, "Type the user's email to confirm", 400);
    return;
  }
  try {
    const result = await deletionService.purgeUser(userId, req.user!.email, confirm);
    sendSuccess(res, result, 'User permanently deleted. Their work was reassigned to the organization Owner.');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function exportOrganization(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const organizationId = parseOrganizationId(req.params.id as string);
  if (!organizationId) {
    sendError(res, 'Invalid organization id', 400);
    return;
  }
  try {
    const organization = await adminService.findManagedOrganization(organizationId);
    // Super Admin may read an organization's data only once it is on its way out.
    if (!organization.deletionScheduledFor) {
      sendError(res, 'Only organizations scheduled for deletion can be downloaded', 409);
      return;
    }
    await logAdminAction(req.user!.email, 'ORGANIZATION_EXPORTED', 'ORGANIZATION', organization.id, organization.companyName);
    await streamOrganizationExport(organization.id, organization.companyName, res);
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function exportUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const userId = parseUserId(req.params.id as string);
  if (!userId) {
    sendError(res, 'Invalid user id', 400);
    return;
  }
  try {
    const user = await adminService.findManagedUser(userId);
    if (!user.deletionScheduledFor) {
      sendError(res, 'Only users scheduled for deletion can be downloaded', 409);
      return;
    }
    await logAdminAction(req.user!.email, 'USER_EXPORTED', 'USER', user.id, `${user.firstName} ${user.lastName} (${user.email})`);
    await streamUserExport(user.id, user.email, res);
  } catch (err) {
    handleError(err, res, next);
  }
}
