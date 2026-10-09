import { Response, NextFunction } from 'express';
import { User } from '../models/user.model';
import { OrganizationSetting } from '../models/organization.model';
import { AdminError } from '../services/admin.service';
import { purgeOrganization, purgeUser } from '../services/deletion.service';
import { streamOrganizationExport, streamUserExport } from '../services/export.service';
import { logAdminAction } from '../services/audit.service';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';

async function loadAccount(req: AuthRequest) {
  return User.findByPk(req.user!.userId, {
    attributes: ['id', 'firstName', 'lastName', 'email', 'deletionScheduledFor'],
    include: [{ model: OrganizationSetting, attributes: ['id', 'companyName', 'deletionScheduledFor'] }],
  });
}

export async function getStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await loadAccount(req);
    if (!user) {
      sendError(res, 'Account not found', 404);
      return;
    }
    const isOrganization = req.closureScope === 'organization';
    sendSuccess(
      res,
      {
        scope: req.closureScope,
        name: `${user.firstName} ${user.lastName}`,
        email: user.email,
        organizationName: user.organization?.companyName ?? null,
        deletionScheduledFor: isOrganization ? user.organization?.deletionScheduledFor : user.deletionScheduledFor,
      },
      'Account closure details',
    );
  } catch (err) {
    next(err);
  }
}

export async function downloadExport(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await loadAccount(req);
    if (!user) {
      sendError(res, 'Account not found', 404);
      return;
    }

    if (req.closureScope === 'organization' && user.organization) {
      await logAdminAction(user.email, 'ORGANIZATION_EXPORTED', 'ORGANIZATION', user.organization.id, user.organization.companyName);
      await streamOrganizationExport(user.organization.id, user.organization.companyName, res);
    } else {
      await logAdminAction(user.email, 'USER_EXPORTED', 'USER', user.id, `${user.firstName} ${user.lastName} (${user.email})`);
      await streamUserExport(user.id, user.email, res);
    }
  } catch (err) {
    next(err);
  }
}

export async function deleteNow(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const confirm = typeof req.body?.confirm === 'string' ? req.body.confirm : '';
  if (!confirm.trim()) {
    sendError(res, 'Type the confirmation text to delete', 400);
    return;
  }

  try {
    if (req.closureScope === 'organization') {
      await purgeOrganization(req.user!.orgId, req.user!.email, confirm);
      sendSuccess(res, null, 'Your organization and all of its data have been permanently deleted.');
    } else {
      await purgeUser(req.user!.userId, req.user!.email, confirm);
      sendSuccess(res, null, 'Your account has been permanently deleted.');
    }
  } catch (err) {
    if (err instanceof AdminError) {
      sendError(res, err.message, err.statusCode);
      return;
    }
    next(err);
  }
}
