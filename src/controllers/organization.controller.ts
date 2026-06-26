import { Response, NextFunction } from 'express';
import * as organizationService from '../services/organization.service';
import * as organizationScheduleService from '../services/organization-schedule.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

export async function get(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const org = await organizationService.getOrganization();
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
    const org = await organizationService.updateOrganization(req.body);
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
    const schedule = await organizationScheduleService.getSchedule();
    const nonWorkingDays = await organizationScheduleService.getNonWorkingDays();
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
    const schedule = await organizationScheduleService.upsertSchedule(startTime, endTime, shiftType, nonWorkingDays);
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
    const result = await organizationScheduleService.getWorkingDays();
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
    const result = await organizationScheduleService.updateWorkingDays(req.body.days);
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
    const holidays = await organizationScheduleService.getHolidays();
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
    const holiday = await organizationScheduleService.createHoliday(req.body);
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
    const holiday = await organizationScheduleService.updateHoliday(req.params.id as string, req.body);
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
    await organizationScheduleService.deleteHoliday(req.params.id as string);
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
