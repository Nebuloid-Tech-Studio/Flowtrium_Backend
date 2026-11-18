import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import * as attendance from '../services/attendance.service';
import * as attendanceEntry from '../services/attendance-entry.service';
import * as devices from '../services/device-agent.service';
import { AttendanceError } from '../utils/attendance';
import { sendSuccess, sendError } from '../utils/response';

/** Shared HTTP error boundary for attendance and device management. */
export function attendanceHandler(run: (req: AuthRequest) => Promise<unknown>, message: string, status = 200) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try { sendSuccess(res, await run(req), message, status); }
    catch (error) {
      if (error instanceof AttendanceError) sendError(res, error.message, error.status);
      else next(error);
    }
  };
}

function filters(req: AuthRequest): attendance.AttendanceQuery {
  return { from: req.query.from as string | undefined, to: req.query.to as string | undefined,
    employeeId: req.query.employeeId === undefined ? undefined : Number(req.query.employeeId),
    page: req.query.page === undefined ? undefined : Number(req.query.page), limit: req.query.limit === undefined ? undefined : Number(req.query.limit) };
}

export const checkIn = attendanceHandler((req) => attendance.checkIn(req.user!.orgId, req.user!.userId, req.agent!.id,
  { workMode: req.body.workMode ?? 'WFO', checkInRequestId: req.body.checkInRequestId, notes: req.body.notes }, req.ip), 'Checked in');

export const transition = (action: 'check-out' | 'break-start' | 'break-end') => attendanceHandler((req) => attendance.transitionAttendance(
  req.user!.orgId, req.user!.userId, req.agent!.id, action, { sessionId: req.body.sessionId, breakId: req.body.breakId, reason: req.body.reason }, req.ip), 'Attendance updated');

export const current = attendanceHandler((req) => attendance.getCurrentSession(req.user!.orgId, req.user!.userId), 'Current attendance fetched');
export const mySessions = attendanceHandler((req) => attendance.listSessions(req.user!.orgId, { ...filters(req), employeeId: req.user!.userId }), 'Attendance history fetched');
export const sessions = attendanceHandler((req) => attendance.listSessions(req.user!.orgId, filters(req)), 'Team attendance fetched');
export const summary = attendanceHandler((req) => attendance.getSummary(req.user!.orgId, filters(req)), 'Attendance summary fetched');
// A staff summary is always self-scoped, regardless of query filters.
export const mySummary = attendanceHandler((req) => attendance.getSummary(req.user!.orgId, { ...filters(req), employeeId: req.user!.userId }), 'Attendance summary fetched');
export const listAgents = attendanceHandler((req) => devices.listAgents(req.user!.orgId), 'Devices fetched');
export const registerAgent = attendanceHandler((req) => devices.registerAgent(req.user!.orgId, req.user!.userId,
  { name: req.body.name, deviceType: req.body.deviceType }), 'Device registered. Save the secret now; it is shown only once.', 201);
export const updateAgent = attendanceHandler((req) => devices.changeAgent(req.user!.orgId, req.user!.userId, req.params.id as string,
  { ...(req.body.name !== undefined ? { name: req.body.name } : {}), ...(req.body.isActive !== undefined ? { isActive: req.body.isActive } : {}) }), 'Device updated');
export const revokeAgent = attendanceHandler((req) => devices.changeAgent(req.user!.orgId, req.user!.userId, req.params.id as string, {}, true), 'Device permanently revoked');

export const submitEntry = attendanceHandler((req) => attendanceEntry.submitEntryRequest(req.user!.orgId, req.user!.userId,
  { startedAt: req.body.startedAt, endedAt: req.body.endedAt, workMode: req.body.workMode ?? 'WFO', reason: req.body.reason }), 'Manual entry requested', 201);
export const myEntries = attendanceHandler((req) => attendanceEntry.myEntryRequests(req.user!.orgId, req.user!.userId), 'Manual entry requests fetched');
export const pendingEntries = attendanceHandler((req) => attendanceEntry.pendingEntryRequests(req.user!.orgId, req.user!.userId, req.user!.role), 'Pending manual entries fetched');
export const decideEntry = attendanceHandler((req) => attendanceEntry.decideEntryRequest(req.user!.orgId, req.user!.userId, req.user!.role,
  req.params.id as string, req.body.decision, req.body.note ?? null), 'Manual entry decided');
