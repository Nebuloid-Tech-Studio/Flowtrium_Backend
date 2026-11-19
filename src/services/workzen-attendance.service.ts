import * as adapter from './workzen-api.adapter';
import { withWorkzenAccess } from './workzen-connection.service';

export interface MyWorkzenAttendanceQuery {
  from: string;
  to: string;
  page: number;
  limit: number;
  /** The integration API only ever supports daily or monthly grouping; there is no weekly period server-side. */
  period: 'daily' | 'monthly';
}

export type MyWorkzenAttendance =
  | { mapped: false }
  | {
      mapped: true;
      today: adapter.WorkzenAttendanceStatus;
      sessions: { items: unknown[]; meta: adapter.WorkzenPage };
      summary: unknown;
      from: string;
      to: string;
      timezone: string;
    };

/**
 * Returns the signed-in person's own WorkZen attendance. The WorkZen employee id is never taken from the
 * request: it is the Flowtrium user id from the authenticated token, and it is used only when WorkZen
 * reports an ACTIVE mapping for exactly that id. Without a verified mapping, nothing else is requested.
 */
export async function getMyWorkzenAttendance(
  orgId: string,
  userId: number,
  query: MyWorkzenAttendanceQuery,
): Promise<MyWorkzenAttendance> {
  const externalEmployeeId = String(userId);

  const lookup = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchEmployees(token, { page: 1, limit: 1, externalEmployeeId }),
  );
  const verified = lookup.data.some(
    (row) => row.externalEmployeeId === externalEmployeeId && row.status === 'ACTIVE',
  );
  if (!verified) return { mapped: false };

  const today = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchAttendanceStatus(token, externalEmployeeId),
  );
  const sessions = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchAttendanceSessions(token, {
      from: query.from,
      to: query.to,
      externalEmployeeId,
      page: query.page,
      limit: query.limit,
    }),
  );
  const summary = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchAttendanceSummary(token, {
      from: query.from,
      to: query.to,
      externalEmployeeId,
      period: query.period,
    }),
  );

  return {
    mapped: true,
    today: today.data,
    sessions: { items: sessions.data, meta: sessions.meta },
    summary: summary.data,
    from: sessions.from,
    to: sessions.to,
    timezone: sessions.timezone,
  };
}
