import { Response, NextFunction } from 'express';
import * as organizationService from '../services/organization.service';
import * as organizationScheduleService from '../services/organization-schedule.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest, Role } from '../types';
import { OrganizationSetting } from '../models/organization.model';
import { saveImage, removeImage } from '../services/image-upload.service';

export async function get(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const org = await organizationService.getOrganization(req.user!.orgId);
    // Company records (legal name, website, tax numbers, address) are the Owner's to see,
    // like the Organization settings page. Everyone else gets the name and regional settings.
    if (org && req.user!.role !== Role.OWNER) {
      const { id, companyName, logoUrl, timezone, dateFormat, timeFormat, currency, status } = org;
      sendSuccess(res, { id, companyName, logoUrl, timezone, dateFormat, timeFormat, currency, status }, 'Organization settings fetched successfully');
      return;
    }
    sendSuccess(res, org, 'Organization settings fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const org = await organizationService.createOrganization(req.body);
    sendSuccess(res, org, 'Organization settings created successfully', 201);
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization settings already exist') {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const org = await organizationService.updateOrganization(req.user!.orgId, req.body);
    sendSuccess(res, org, 'Organization settings updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization settings not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function getSchedule(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const schedule = await organizationScheduleService.getSchedule(req.user!.orgId);
    const nonWorkingDays = await organizationScheduleService.getNonWorkingDays(req.user!.orgId);
    sendSuccess(res, { ...schedule?.toJSON(), nonWorkingDays }, 'Working schedule fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function upsertSchedule(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { startTime, endTime, shiftType, nonWorkingDays } = req.body;
    const schedule = await organizationScheduleService.upsertSchedule(req.user!.orgId, startTime, endTime, shiftType, nonWorkingDays);
    sendSuccess(res, schedule, 'Working schedule updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function getWorkingDays(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await organizationScheduleService.getWorkingDays(req.user!.orgId);
    sendSuccess(res, result, 'Working days fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function updateWorkingDays(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await organizationScheduleService.updateWorkingDays(req.user!.orgId, req.body.days);
    sendSuccess(res, result, 'Working days updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'At least one working day must be enabled') {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

export async function getHolidays(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const holidays = await organizationScheduleService.getHolidays(req.user!.orgId);
    sendSuccess(res, holidays, 'Holidays fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function createHoliday(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const holiday = await organizationScheduleService.createHoliday(req.user!.orgId, req.body);
    sendSuccess(res, holiday, 'Holiday created successfully', 201);
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'A holiday already exists on this date') {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}

export async function updateHoliday(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const holiday = await organizationScheduleService.updateHoliday(req.user!.orgId, req.params.id as string, req.body);
    sendSuccess(res, holiday, 'Holiday updated successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Holiday not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'A holiday already exists on this date') {
      sendError(res, err.message, 409);
      return;
    }
    next(err);
  }
}

export async function deleteHoliday(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await organizationScheduleService.deleteHoliday(req.user!.orgId, req.params.id as string);
    sendSuccess(res, null, 'Holiday deleted successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Organization not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Holiday not found') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

/** Sets the organization's logo (Owner only); the previous one is deleted. */
export async function uploadLogo(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const org = await OrganizationSetting.findByPk(req.user!.orgId, { attributes: ['id', 'logoUrl'] });
    if (!org) {
      sendError(res, 'Organization not found', 404);
      return;
    }
    const url = await saveImage('logos', req.file);
    const previous = org.logoUrl;
    await org.update({ logoUrl: url });
    await removeImage(previous);
    sendSuccess(res, { logoUrl: url }, 'Logo updated');
  } catch (err) {
    if (err instanceof Error && ['Choose an image to upload', 'The image must be a PNG, JPG or WebP file'].includes(err.message)) {
      sendError(res, err.message, 422);
      return;
    }
    next(err);
  }
}

/** Removes the organization's logo (Owner only). */
export async function removeLogo(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const org = await OrganizationSetting.findByPk(req.user!.orgId, { attributes: ['id', 'logoUrl'] });
    if (!org) {
      sendError(res, 'Organization not found', 404);
      return;
    }
    const previous = org.logoUrl;
    await org.update({ logoUrl: null });
    await removeImage(previous);
    sendSuccess(res, { logoUrl: null }, 'Logo removed');
  } catch (err) {
    next(err);
  }
}
