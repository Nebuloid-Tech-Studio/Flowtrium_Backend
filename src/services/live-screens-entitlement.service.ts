import sequelize from '../config/database';
import { EntitlementFeature, EntitlementStatus, OrganizationEntitlement } from '../models/organization-entitlement.model';
import { LiveScreensError } from './workzen-live.errors';

/**
 * Hold a shared row lock for the operation. A revoke takes an exclusive lock on this same row, so after the revoke
 * commits no in-flight request or lease renewal can create new remote access. Missing rows fail closed.
 */
export async function withLiveScreensGrant<T>(organizationId: string, work: () => Promise<T>): Promise<T> {
  return sequelize.transaction(async (transaction) => {
    const grant = await OrganizationEntitlement.findOne({
      where: { organizationId, feature: EntitlementFeature.WORKZEN_LIVE_SCREENS },
      attributes: ['id', 'status'],
      transaction,
      lock: transaction.LOCK.SHARE,
    });
    if (!grant || grant.status !== EntitlementStatus.ENABLED) {
      throw new LiveScreensError('LIVE_SCREENS_DISABLED', 403, 'Live screens are not available for your organization.');
    }
    return work();
  });
}
