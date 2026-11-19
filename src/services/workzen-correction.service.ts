import * as adapter from './workzen-api.adapter';
import { withWorkzenAccess } from './workzen-connection.service';

export interface MyWorkzenCorrectionsQuery {
  page: number;
  limit: number;
  status?: string;
  from?: string;
  to?: string;
}

export type MyWorkzenCorrections =
  | { mapped: false }
  | {
      mapped: true;
      items: adapter.WorkzenCorrection[];
      meta: adapter.WorkzenPage;
    };

/**
 * Returns the signed-in person's own WorkZen attendance correction request history. Mirrors
 * getMyWorkzenAttendance / getMyWorkzenLeave / getMyWorkzenHolidays exactly: the WorkZen employee id is
 * never taken from the request, only from the authenticated Flowtrium user id, and nothing is fetched
 * unless WorkZen reports an ACTIVE mapping for exactly that id. Read-only: no submission, approval or
 * rejection is possible through this path.
 */
export async function getMyWorkzenCorrections(
  orgId: string,
  userId: number,
  query: MyWorkzenCorrectionsQuery,
): Promise<MyWorkzenCorrections> {
  const externalEmployeeId = String(userId);

  const lookup = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchEmployees(token, { page: 1, limit: 1, externalEmployeeId }),
  );
  const verified = lookup.data.some(
    (row) => row.externalEmployeeId === externalEmployeeId && row.status === 'ACTIVE',
  );
  if (!verified) return { mapped: false };

  const corrections = await withWorkzenAccess(orgId, (token) =>
    adapter.fetchCorrections(token, {
      externalEmployeeId,
      status: query.status,
      from: query.from,
      to: query.to,
      page: query.page,
      limit: query.limit,
    }),
  );

  return { mapped: true, items: corrections.data, meta: corrections.meta };
}
