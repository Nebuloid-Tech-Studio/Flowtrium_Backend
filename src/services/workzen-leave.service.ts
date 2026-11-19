import * as adapter from './workzen-api.adapter';
import { withWorkzenAccess } from './workzen-connection.service';

export interface MyWorkzenLeaveQuery {
  page: number;
  limit: number;
  status?: string;
  leaveTypeId?: string;
  from?: string;
  to?: string;
}

export type MyWorkzenLeave =
  | { mapped: false }
  | {
      mapped: true;
      balances: adapter.WorkzenLeaveBalancesResponse;
      requests: { items: adapter.WorkzenLeaveRequest[]; meta: adapter.WorkzenPage };
    };

/**
 * Returns the signed-in person's own WorkZen leave balances and request history. Mirrors
 * getMyWorkzenAttendance exactly: the WorkZen employee id is never taken from the request, only from
 * the authenticated Flowtrium user id, and nothing is fetched unless WorkZen reports an ACTIVE mapping
 * for exactly that id.
 */
export async function getMyWorkzenLeave(
  orgId: string,
  userId: number,
  query: MyWorkzenLeaveQuery,
): Promise<MyWorkzenLeave> {
  const externalEmployeeId = String(userId);

  const lookup = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchEmployees(token, { page: 1, limit: 1, externalEmployeeId }),
  );
  const verified = lookup.data.some(
    (row) => row.externalEmployeeId === externalEmployeeId && row.status === 'ACTIVE',
  );
  if (!verified) return { mapped: false };

  const balances = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchLeaveBalances(token, { externalEmployeeId, leaveTypeId: query.leaveTypeId }),
  );
  const requests = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchLeaveRequests(token, {
      externalEmployeeId,
      leaveTypeId: query.leaveTypeId,
      status: query.status,
      from: query.from,
      to: query.to,
      page: query.page,
      limit: query.limit,
    }),
  );

  return {
    mapped: true,
    balances: balances.data,
    requests: { items: requests.data, meta: requests.meta },
  };
}
