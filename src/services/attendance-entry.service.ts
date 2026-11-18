import { randomUUID } from 'crypto';
import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { AttendanceSession, WorkMode } from '../models/attendance-session.model';
import { AttendanceEntryRequest, EntryRequestStatus } from '../models/attendance-entry-request.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { Role as RoleEnum } from '../types';
import { AttendanceError } from '../utils/attendance';
import { recordActivity } from './activity-event.service';
import { notify } from './notification.service';

/**
 * Manual entries: time a person worked but no device recorded (a forgotten or missed day).
 * A request never opens a live session. Only an approved request becomes an attendance session,
 * so the browser still cannot clock anyone in. Approvers are the Owner and managers with
 * is the Owner only; nobody decides their own request.
 */

const MAX_BACKDATE_DAYS = 60;
const MAX_ENTRY_HOURS = 24;

export interface EntryInput {
  startedAt: string;
  endedAt: string;
  workMode: WorkMode;
  reason: string;
}

function serialize(row: AttendanceEntryRequest, names?: Map<number, string>) {
  return {
    id: row.id,
    employeeId: row.employeeId,
    employeeName: names?.get(row.employeeId) ?? null,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    workMode: row.workMode,
    reason: row.reason,
    status: row.status as EntryRequestStatus,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
    decisionNote: row.decisionNote,
    sessionId: row.sessionId,
    createdAt: row.createdAt,
  };
}

async function namesFor(ids: number[]): Promise<Map<number, string>> {
  const users = await User.findAll({ where: { id: [...new Set(ids)] }, attributes: ['id', 'name'] });
  return new Map(users.map((u) => [u.id, u.name]));
}

/** Staff can only record time within the last 60 days, and never in the future. */
function validateWindow(start: Date, end: Date, now: Date): void {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new AttendanceError('Start and end must be valid date and time values', 400);
  }
  if (end <= start) throw new AttendanceError('The end time must be after the start time', 400);
  if (end.getTime() - start.getTime() > MAX_ENTRY_HOURS * 3600000) {
    throw new AttendanceError(`A manual entry can cover at most ${MAX_ENTRY_HOURS} hours`, 400);
  }
  if (end > now) throw new AttendanceError('A manual entry cannot end in the future', 400);
  if (start.getTime() < now.getTime() - MAX_BACKDATE_DAYS * 86400000) {
    throw new AttendanceError(`Manual entries can go back at most ${MAX_BACKDATE_DAYS} days`, 400);
  }
}

async function assertNoOverlap(
  orgId: string,
  employeeId: number,
  start: Date,
  end: Date,
  transaction?: Transaction,
  ignoreRequestId?: string,
): Promise<void> {
  const session = await AttendanceSession.findOne({
    where: {
      organizationId: orgId,
      employeeId,
      startedAt: { [Op.lt]: end },
      [Op.or]: [{ endedAt: null }, { endedAt: { [Op.gt]: start } }],
    },
    transaction,
  });
  if (session) throw new AttendanceError('This overlaps an attendance session that is already recorded', 409);

  const pending = await AttendanceEntryRequest.findOne({
    where: {
      organizationId: orgId,
      employeeId,
      status: 'PENDING',
      startedAt: { [Op.lt]: end },
      endedAt: { [Op.gt]: start },
      ...(ignoreRequestId ? { id: { [Op.ne]: ignoreRequestId } } : {}),
    },
    transaction,
  });
  if (pending) throw new AttendanceError('This overlaps a manual entry that is already waiting for approval', 409);
}

async function ownerIds(orgId: string): Promise<number[]> {
  const people = await User.findAll({
    where: { organizationId: orgId, status: 'ACTIVE' },
    attributes: ['id'],
    include: [{ model: Role, attributes: [], where: { name: 'Owner', isSystem: true } }],
  });
  return people.map((p) => p.id);
}

export async function submitEntryRequest(orgId: string, employeeId: number, input: EntryInput) {
  const now = new Date();
  const start = new Date(input.startedAt);
  const end = new Date(input.endedAt);
  validateWindow(start, end, now);
  await assertNoOverlap(orgId, employeeId, start, end);

  const row = await AttendanceEntryRequest.create({
    organizationId: orgId,
    employeeId,
    startedAt: start,
    endedAt: end,
    workMode: input.workMode,
    reason: input.reason,
    status: 'PENDING',
  });

  const requester = await namesFor([employeeId]);
  void notify({
    organizationId: orgId,
    recipients: await ownerIds(orgId),
    actorId: employeeId,
    type: 'ATTENDANCE_ENTRY',
    title: `${requester.get(employeeId) ?? 'Someone'} asked to add a manual attendance entry`,
    message: 'Open Attendance to approve or reject it.',
  });
  void recordActivity({
    organizationId: orgId,
    userId: employeeId,
    action: 'ATTENDANCE_ENTRY_REQUESTED',
    details: { requestId: row.id, startedAt: start, endedAt: end },
  });
  return serialize(row, requester);
}

export async function myEntryRequests(orgId: string, employeeId: number) {
  const rows = await AttendanceEntryRequest.findAll({
    where: { organizationId: orgId, employeeId },
    order: [['createdAt', 'DESC']],
    limit: 50,
  });
  return rows.map((row) => serialize(row));
}

/** Requests waiting for the Owner's decision. */
export async function pendingEntryRequests(orgId: string, approverId: number, approverRole: RoleEnum) {
  if (approverRole !== RoleEnum.OWNER) throw new AttendanceError('Only the Owner can approve manual entries', 403);
  const rows = await AttendanceEntryRequest.findAll({
    where: { organizationId: orgId, status: 'PENDING', employeeId: { [Op.ne]: approverId } },
    order: [['createdAt', 'ASC']],
    limit: 100,
  });
  const names = await namesFor(rows.map((r) => r.employeeId));
  return rows.map((row) => serialize(row, names));
}

export async function decideEntryRequest(
  orgId: string,
  approverId: number,
  approverRole: RoleEnum,
  requestId: string,
  decision: 'APPROVE' | 'REJECT',
  note?: string | null,
) {
  if (approverRole !== RoleEnum.OWNER) throw new AttendanceError('Only the Owner can approve manual entries', 403);
  const existing = await AttendanceEntryRequest.findOne({ where: { id: requestId, organizationId: orgId } });
  if (!existing) throw new AttendanceError('Manual entry request not found', 404);
  if (existing.employeeId === approverId) {
    throw new AttendanceError('You cannot decide your own manual entry request', 403);
  }

  const result = await sequelize.transaction(async (tx) => {
    // Lock the request so two approvers cannot both decide it.
    const row = await AttendanceEntryRequest.findOne({
      where: { id: requestId, organizationId: orgId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!row) throw new AttendanceError('Manual entry request not found', 404);
    if (row.status !== 'PENDING') throw new AttendanceError('This request was already decided', 409);

    const now = new Date();
    if (decision === 'APPROVE') {
      // Re-check: a device check-in may have been recorded since the request was made.
      await assertNoOverlap(orgId, row.employeeId, row.startedAt, row.endedAt, tx, row.id);
      const session = await AttendanceSession.create(
        {
          organizationId: orgId,
          employeeId: row.employeeId,
          agentId: null,
          source: 'MANUAL',
          manualEntryId: row.id,
          workMode: row.workMode,
          startedAt: row.startedAt,
          endedAt: row.endedAt,
          checkInRequestId: randomUUID(),
          notes: `Manual entry: ${row.reason}`,
        },
        { transaction: tx },
      );
      await row.update(
        { status: 'APPROVED', decidedBy: approverId, decidedAt: now, decisionNote: note ?? null, sessionId: session.id },
        { transaction: tx },
      );
    } else {
      await row.update(
        { status: 'REJECTED', decidedBy: approverId, decidedAt: now, decisionNote: note ?? null },
        { transaction: tx },
      );
    }
    return row;
  });

  const approved = decision === 'APPROVE';
  void notify({
    organizationId: orgId,
    recipients: [result.employeeId],
    actorId: approverId,
    type: 'ATTENDANCE_ENTRY',
    title: approved ? 'Your manual attendance entry was approved' : 'Your manual attendance entry was rejected',
    message: note ?? null,
  });
  void recordActivity({
    organizationId: orgId,
    userId: approverId,
    action: approved ? 'ATTENDANCE_ENTRY_APPROVED' : 'ATTENDANCE_ENTRY_REJECTED',
    details: { requestId: result.id, employeeId: result.employeeId, note: note ?? null },
  });

  const names = await namesFor([result.employeeId]);
  return serialize(result, names);
}
