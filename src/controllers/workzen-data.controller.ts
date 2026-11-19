import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import * as adapter from '../services/workzen-api.adapter';
import { withWorkzenAccess, WorkzenFlowError } from '../services/workzen-connection.service';
import { suggestEmployees as submitEmployeeSuggestions } from '../services/workzen-employee.service';
import { getMyWorkzenAttendance } from '../services/workzen-attendance.service';
import { getMyWorkzenLeave } from '../services/workzen-leave.service';
import { getMyWorkzenHolidays } from '../services/workzen-holiday.service';
import { getMyWorkzenCorrections } from '../services/workzen-correction.service';

/** Maps a fixed reason to an HTTP status. Carries WorkZen's requestId for diagnostics only. */
export function sendWorkzenFailure(res: Response, err: WorkzenFlowError): void {
  const statuses: Record<string, number> = {
    not_connected: 409,
    reauth_required: 409,
    insufficient_scope: 403,
    employee_not_mapped: 404,
    rate_limited: 429,
    provider_unavailable: 502,
    client_rejected: 502,
    revocation_failed: 502,
  };
  const status = statuses[err.reason] ?? 502;
  if (err.retryAfterMs) res.set('Retry-After', String(Math.ceil(err.retryAfterMs / 1000)));
  console.error(`[WorkZen] ${err.reason}${err.requestId ? ` requestId=${err.requestId}` : ''}`);
  res.status(status).json({ success: false, message: 'WorkZen request failed', code: err.reason, requestId: err.requestId });
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function dateParam(value: unknown): string | null {
  return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : null;
}

function externalIdParam(value: unknown): string | undefined | null {
  if (value === undefined || value === '') return undefined;
  return typeof value === 'string' && value.length <= 200 ? value : null;
}

function intParam(value: unknown, fallback: number, min: number, max: number): number | null {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

async function run<T>(req: AuthRequest, res: Response, next: NextFunction, call: (orgId: string) => Promise<T>, message: string, shape: (value: T) => unknown = (v) => v): Promise<void> {
  try {
    sendSuccess(res, shape(await call(req.user!.orgId)), message);
  } catch (err) {
    if (err instanceof WorkzenFlowError) {
      sendWorkzenFailure(res, err);
      return;
    }
    next(err);
  }
}

/** Employees and their WorkZen mapping status. Pending mappings are visible here, but approving them happens in WorkZen. */
export async function listEmployees(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const page = intParam(req.query.page, 1, 1, 100_000);
  const limit = intParam(req.query.limit, 20, 1, 100);
  if (page === null || limit === null) return sendError(res, 'Invalid pagination', 400);
  await run(req, res, next, (orgId) => withWorkzenAccess(orgId, (t) => adapter.fetchEmployees(t, { page, limit })),
    'WorkZen employees fetched', (r) => ({ items: r.data, meta: r.meta }));
}

/** Submits this organization's employees to WorkZen as suggestions. Approval stays with WorkZen's owners. */
export async function suggestEmployees(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  await run(req, res, next, (orgId) => submitEmployeeSuggestions(orgId), 'Employees submitted to WorkZen for approval');
}

export async function attendanceStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const externalEmployeeId = externalIdParam(req.query.externalEmployeeId);
  if (!externalEmployeeId) return sendError(res, 'externalEmployeeId is required', 400);
  await run(req, res, next, (orgId) => withWorkzenAccess(orgId, (t) => adapter.fetchAttendanceStatus(t, externalEmployeeId)),
    'WorkZen attendance status fetched', (r) => r.data);
}

export async function attendanceSessions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const from = dateParam(req.query.from);
  const to = dateParam(req.query.to);
  const externalEmployeeId = externalIdParam(req.query.externalEmployeeId);
  const page = intParam(req.query.page, 1, 1, 100_000);
  const limit = intParam(req.query.limit, 20, 1, 100);
  if (!from || !to || externalEmployeeId === null || page === null || limit === null) {
    return sendError(res, 'from, to (YYYY-MM-DD) and valid paging are required', 400);
  }
  await run(req, res, next,
    (orgId) => withWorkzenAccess(orgId, (t) => adapter.fetchAttendanceSessions(t, { from, to, externalEmployeeId, page, limit })),
    'WorkZen attendance sessions fetched',
    (r) => ({ items: r.data, meta: r.meta, from: r.from, to: r.to, timezone: r.timezone }));
}

export async function attendanceSummary(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const from = dateParam(req.query.from);
  const to = dateParam(req.query.to);
  const externalEmployeeId = externalIdParam(req.query.externalEmployeeId);
  const period = req.query.period === undefined ? 'daily' : req.query.period;
  if (!from || !to || externalEmployeeId === null || (period !== 'daily' && period !== 'monthly')) {
    return sendError(res, 'from, to (YYYY-MM-DD) and period (daily|monthly) are required', 400);
  }
  await run(req, res, next,
    (orgId) => withWorkzenAccess(orgId, (t) => adapter.fetchAttendanceSummary(t, { from, to, externalEmployeeId, period })),
    'WorkZen attendance summary fetched', (r) => r.data);
}

/** The signed-in person's own attendance. Any role may call it; it never accepts an employee id from the client. */
export async function myAttendance(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const from = dateParam(req.query.from);
  const to = dateParam(req.query.to);
  const page = intParam(req.query.page, 1, 1, 100_000);
  const limit = intParam(req.query.limit, 20, 1, 100);
  const period = req.query.period === undefined ? 'daily' : req.query.period;
  if (!from || !to || page === null || limit === null || (period !== 'daily' && period !== 'monthly')) {
    return sendError(res, 'from, to (YYYY-MM-DD), valid paging and period (daily|monthly) are required', 400);
  }
  const userId = req.user!.userId;
  await run(req, res, next, (orgId) => getMyWorkzenAttendance(orgId, userId, { from, to, page, limit, period }),
    'WorkZen attendance fetched');
}

/** The signed-in person's own leave balances and request history. Any role may call it; it never
 * accepts an employee id or leaveTypeId filter-only lookup for someone else. */
export async function myLeave(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const page = intParam(req.query.page, 1, 1, 100_000);
  const limit = intParam(req.query.limit, 20, 1, 100);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const leaveTypeId = typeof req.query.leaveTypeId === 'string' ? req.query.leaveTypeId : undefined;
  const from = req.query.from === undefined ? undefined : dateParam(req.query.from);
  const to = req.query.to === undefined ? undefined : dateParam(req.query.to);
  if (page === null || limit === null || from === null || to === null) {
    return sendError(res, 'Invalid paging or date filters', 400);
  }
  const userId = req.user!.userId;
  await run(req, res, next,
    (orgId) => getMyWorkzenLeave(orgId, userId, { page, limit, status, leaveTypeId, from: from ?? undefined, to: to ?? undefined }),
    'WorkZen leave fetched');
}

/** The signed-in person's own applicable holiday calendar. Any role may call it; it never accepts an
 * employee id from the client. */
export async function myHolidays(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const from = dateParam(req.query.from);
  const to = dateParam(req.query.to);
  if (!from || !to) return sendError(res, 'from and to (YYYY-MM-DD) are required', 400);
  const userId = req.user!.userId;
  await run(req, res, next, (orgId) => getMyWorkzenHolidays(orgId, userId, { from, to }), 'WorkZen holidays fetched');
}

/** The signed-in person's own attendance correction request history. Any role may call it; it never
 * accepts an employee id from the client, and there is no submit/approve/reject here — read-only. */
export async function myCorrections(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const page = intParam(req.query.page, 1, 1, 100_000);
  const limit = intParam(req.query.limit, 20, 1, 100);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const from = req.query.from === undefined ? undefined : dateParam(req.query.from);
  const to = req.query.to === undefined ? undefined : dateParam(req.query.to);
  if (page === null || limit === null || from === null || to === null) {
    return sendError(res, 'Invalid paging or date filters', 400);
  }
  const userId = req.user!.userId;
  await run(req, res, next,
    (orgId) => getMyWorkzenCorrections(orgId, userId, { page, limit, status, from: from ?? undefined, to: to ?? undefined }),
    'WorkZen corrections fetched');
}

export async function attendanceIdle(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const from = dateParam(req.query.from);
  const to = dateParam(req.query.to);
  const externalEmployeeId = externalIdParam(req.query.externalEmployeeId);
  if (!from || !to || externalEmployeeId === null) return sendError(res, 'from and to (YYYY-MM-DD) are required', 400);
  await run(req, res, next,
    (orgId) => withWorkzenAccess(orgId, (t) => adapter.fetchAttendanceIdle(t, { from, to, externalEmployeeId })),
    'WorkZen idle time fetched', (r) => r.data);
}
