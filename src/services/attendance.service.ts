import { Op, Transaction, WhereOptions } from 'sequelize';
import sequelize from '../config/database';
import { AttendanceSession, WorkMode } from '../models/attendance-session.model';
import { AttendanceBreak } from '../models/attendance-break.model';
import { DeviceAgent } from '../models/device-agent.model';
import { User } from '../models/user.model';
import { AttendanceError, attendanceRange, attendanceTotals } from '../utils/attendance';
import { ActivityEventAction, recordActivity } from './activity-event.service';

const includes = [
  { model: AttendanceBreak, separate: true, order: [['startedAt', 'ASC']] as [string, string][] },
  { model: User, attributes: ['id', 'name', 'email'] },
  { model: DeviceAgent, attributes: ['id', 'name', 'deviceType'] },
];

function sessionSummary(session: AttendanceSession, now = new Date()) {
  return {
    id: session.id, employeeId: session.employeeId, employee: session.employee,
    agent: session.agent ? { id: session.agent.id, name: session.agent.name, deviceType: session.agent.deviceType } : null,
    workMode: session.workMode, startedAt: session.startedAt, endedAt: session.endedAt, notes: session.notes,
    status: session.endedAt ? 'CHECKED_OUT' : session.breaks?.some((b) => !b.endedAt) ? 'ON_BREAK' : 'WORKING',
    breaks: (session.breaks ?? []).map((b) => ({ id: b.id, startedAt: b.startedAt, endedAt: b.endedAt, reason: b.reason })),
    ...attendanceTotals(session, session.breaks ?? [], now),
  };
}

/** All transitions serialize on the employee row; recheck the device while holding its lock. */
async function withAttendanceLock<T>(orgId: string, employeeId: number, agentId: string, ip: string | undefined,
  action: (transaction: Transaction, now: Date) => Promise<T>) {
  return sequelize.transaction(async (transaction) => {
    const employee = await User.findOne({ where: { id: employeeId, organizationId: orgId, status: 'ACTIVE', deletionScheduledFor: null }, transaction, lock: transaction.LOCK.UPDATE });
    if (!employee) throw new AttendanceError('Employee not found', 404);
    const agent = await DeviceAgent.findOne({ where: { id: agentId, organizationId: orgId, isActive: true, revokedAt: null }, transaction, lock: transaction.LOCK.UPDATE });
    if (!agent) throw new AttendanceError('Device is inactive or revoked', 401);
    const now = new Date();
    await agent.update({ lastSeenAt: now, lastIp: ip ?? null }, { transaction });
    return action(transaction, now);
  });
}

async function closeSession(session: AttendanceSession, now: Date, transaction: Transaction) {
  await AttendanceBreak.update({ endedAt: now }, { where: { sessionId: session.id, endedAt: null }, transaction });
  await session.update({ endedAt: now }, { transaction });
}

async function loadSession(orgId: string, id: string) {
  const session = await AttendanceSession.findOne({ where: { id, organizationId: orgId }, include: includes });
  if (!session) throw new AttendanceError('Session not found', 404);
  return sessionSummary(session);
}

export async function checkIn(orgId: string, employeeId: number, agentId: string,
  input: { workMode: WorkMode; checkInRequestId: string; notes?: string }, ip?: string) {
  const result = await withAttendanceLock(orgId, employeeId, agentId, ip, async (transaction, now) => {
    const existing = await AttendanceSession.findOne({ where: { organizationId: orgId, employeeId, checkInRequestId: input.checkInRequestId }, transaction });
    if (existing) {
      if (existing.workMode !== input.workMode || existing.agentId !== agentId || (existing.notes ?? '') !== (input.notes ?? '')) {
        throw new AttendanceError('Check-in request ID was already used with different data', 409);
      }
      return { id: existing.id, replayed: true, autoClosedSessionId: null as string | null };
    }
    const active = await AttendanceSession.findOne({ where: { organizationId: orgId, employeeId, endedAt: null }, transaction });
    if (active) await closeSession(active, now, transaction);
    const session = await AttendanceSession.create({ organizationId: orgId, employeeId, agentId, workMode: input.workMode,
      checkInRequestId: input.checkInRequestId, notes: input.notes ?? null, startedAt: now, ipAddress: ip ?? null }, { transaction });
    return { id: session.id, replayed: false, autoClosedSessionId: active?.id ?? null };
  });
  if (!result.replayed) {
    if (result.autoClosedSessionId) await recordActivity({ organizationId: orgId, userId: employeeId, action: 'ATTENDANCE_AUTO_CLOSED', details: { sessionId: result.autoClosedSessionId, agentId } });
    await recordActivity({ organizationId: orgId, userId: employeeId, action: 'ATTENDANCE_CHECKED_IN', details: { sessionId: result.id, agentId } });
  }
  return { session: await loadSession(orgId, result.id), replayed: result.replayed, autoClosedSessionId: result.autoClosedSessionId };
}

export async function transitionAttendance(orgId: string, employeeId: number, agentId: string,
  action: 'check-out' | 'break-start' | 'break-end', input: { sessionId: string; breakId?: string; reason?: string }, ip?: string) {
  const changed = await withAttendanceLock(orgId, employeeId, agentId, ip, async (transaction, now) => {
    const session = await AttendanceSession.findOne({ where: { id: input.sessionId, organizationId: orgId, employeeId }, transaction });
    if (!session) throw new AttendanceError('Session not found', 404);
    if (action === 'check-out') {
      if (session.endedAt) return false; // A late checkout retry must never close a newer session.
      await closeSession(session, now, transaction);
      return true;
    }
    if (session.endedAt) throw new AttendanceError('Session is already closed', 409);
    const activeBreak = await AttendanceBreak.findOne({ where: { sessionId: session.id, endedAt: null }, transaction });
    if (action === 'break-start') {
      if (activeBreak) return false;
      await AttendanceBreak.create({ sessionId: session.id, startedAt: now, reason: input.reason ?? null }, { transaction });
    } else {
      const target = await AttendanceBreak.findOne({ where: { id: input.breakId, sessionId: session.id }, transaction });
      if (!target) throw new AttendanceError('Break not found', 404);
      if (target.endedAt) return false;
      await target.update({ endedAt: now }, { transaction });
    }
    return true;
  });
  const actions: Record<typeof action, ActivityEventAction> = {
    'check-out': 'ATTENDANCE_CHECKED_OUT', 'break-start': 'ATTENDANCE_BREAK_STARTED', 'break-end': 'ATTENDANCE_BREAK_ENDED',
  };
  if (changed) await recordActivity({ organizationId: orgId, userId: employeeId, action: actions[action], details: { sessionId: input.sessionId, agentId } });
  return loadSession(orgId, input.sessionId);
}

export async function getCurrentSession(orgId: string, employeeId: number) {
  const session = await AttendanceSession.findOne({ where: { organizationId: orgId, employeeId, endedAt: null }, include: includes });
  return session ? sessionSummary(session) : null;
}

export interface AttendanceQuery { employeeId?: number; from?: string; to?: string; page?: number; limit?: number }

function sessionWhere(orgId: string, query: AttendanceQuery) {
  const range = attendanceRange(query.from, query.to);
  const where: WhereOptions = { organizationId: orgId, ...(query.employeeId ? { employeeId: query.employeeId } : {}),
    startedAt: { [Op.lt]: range.to }, [Op.or]: [{ endedAt: null }, { endedAt: { [Op.gt]: range.from } }] };
  return { range, where };
}

export async function listSessions(orgId: string, query: AttendanceQuery) {
  const { where, range } = sessionWhere(orgId, query);
  const page = query.page ?? 1;
  const limit = query.limit ?? 20;
  const { rows, count } = await AttendanceSession.findAndCountAll({ where, include: includes, distinct: true,
    order: [['startedAt', 'DESC'], ['id', 'DESC']], limit, offset: (page - 1) * limit });
  const now = new Date();
  return { sessions: rows.map((s) => sessionSummary(s, now)), meta: { page, limit, total: count, totalPages: Math.ceil(count / limit) }, range };
}

export async function getSummary(orgId: string, query: AttendanceQuery) {
  const { where, range } = sessionWhere(orgId, query);
  const sessions = await AttendanceSession.findAll({ where, include: includes, order: [['employeeId', 'ASC']] });
  const now = new Date();
  const employees = new Map<number, { employeeId: number; name: string; sessionCount: number; workedSeconds: number; breakSeconds: number; activeSessions: number }>();
  for (const session of sessions) {
    const row = employees.get(session.employeeId) ?? { employeeId: session.employeeId, name: session.employee?.name ?? 'Employee', sessionCount: 0, workedSeconds: 0, breakSeconds: 0, activeSessions: 0 };
    const totals = attendanceTotals(session, session.breaks ?? [], now, range);
    row.sessionCount++;
    row.workedSeconds += totals.workedSeconds;
    row.breakSeconds += totals.breakSeconds;
    if (!session.endedAt) row.activeSessions++;
    employees.set(session.employeeId, row);
  }
  return { employees: [...employees.values()], range };
}
