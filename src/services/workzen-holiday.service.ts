import * as adapter from './workzen-api.adapter';
import { withWorkzenAccess } from './workzen-connection.service';

export interface MyWorkzenHolidaysQuery {
  from: string;
  to: string;
}

export type MyWorkzenHolidays =
  | { mapped: false }
  | { mapped: true; holidays: adapter.WorkzenHolidaysResponse };

/**
 * Returns the signed-in person's own applicable WorkZen holiday calendar. Mirrors
 * getMyWorkzenAttendance / getMyWorkzenLeave exactly: the WorkZen employee id is never taken from the
 * request, only from the authenticated Flowtrium user id, and nothing is fetched unless WorkZen reports
 * an ACTIVE mapping for exactly that id.
 */
export async function getMyWorkzenHolidays(
  orgId: string,
  userId: number,
  query: MyWorkzenHolidaysQuery,
): Promise<MyWorkzenHolidays> {
  const externalEmployeeId = String(userId);

  const lookup = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchEmployees(token, { page: 1, limit: 1, externalEmployeeId }),
  );
  const verified = lookup.data.some(
    (row) => row.externalEmployeeId === externalEmployeeId && row.status === 'ACTIVE',
  );
  if (!verified) return { mapped: false };

  const holidays = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchHolidays(token, { externalEmployeeId, from: query.from, to: query.to }),
  );

  return { mapped: true, holidays: holidays.data };
}
