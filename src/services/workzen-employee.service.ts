import { User } from '../models/user.model';
import { UserStatus } from '../types';
import * as adapter from './workzen-api.adapter';
import { withWorkzenAccess } from './workzen-connection.service';

const BATCH_SIZE = 100;

/**
 * Sends this organization's active employees to WorkZen as link suggestions, using the Flowtrium user
 * id as the stable external employee id. WorkZen keeps them PENDING until one of its owners or admins
 * approves them there. This changes no account, role, password or email on either side.
 */
export async function suggestEmployees(orgId: string): Promise<{ submitted: number; byStatus: Record<string, number> }> {
  const users = await User.findAll({
    where: { organizationId: orgId, status: UserStatus.ACTIVE, deletionScheduledFor: null },
    attributes: ['id', 'name', 'email'],
    order: [['id', 'ASC']],
  });

  const byStatus: Record<string, number> = {};
  for (let start = 0; start < users.length; start += BATCH_SIZE) {
    const employees: adapter.WorkzenMatchInput[] = users.slice(start, start + BATCH_SIZE).map((user) => {
      const displayName = user.name?.trim().slice(0, 120);
      return {
        externalEmployeeId: String(user.id),
        email: user.email,
        emailVerified: false,
        ...(displayName ? { displayName } : {}),
      };
    });
    const result = await withWorkzenAccess(orgId, (token) => adapter.matchEmployees(token, employees));
    for (const row of result.data) byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
  }
  return { submitted: users.length, byStatus };
}
