import type { User } from '../models/user.model';
import type { ClosureScope } from '../types';

export const ACCOUNT_DEACTIVATED = 'Your account has been deactivated. Please contact support.';
export const ORGANIZATION_DEACTIVATED = "Your organization's access has been disabled. Please contact support.";
export const ACCOUNT_SCHEDULED = 'This account is scheduled for deletion. Please contact support.';
export const ORGANIZATION_SCHEDULED = 'Your organization is scheduled for deletion. Please contact support.';

const BLOCK_MESSAGES = new Set([ACCOUNT_DEACTIVATED, ORGANIZATION_DEACTIVATED, ACCOUNT_SCHEDULED, ORGANIZATION_SCHEDULED]);

/** Returns the reason a user may not use the app, or null if they may. Expects `organization` to be loaded. */
export function getAccessBlock(user: User | null): string | null {
  if (!user) return 'Authentication required';
  if (user.organization?.deletionScheduledFor) return ORGANIZATION_SCHEDULED;
  if (user.organization?.status === 'INACTIVE') return ORGANIZATION_DEACTIVATED;
  if (user.deletionScheduledFor) return ACCOUNT_SCHEDULED;
  if (user.status === 'INACTIVE') return ACCOUNT_DEACTIVATED;
  return null;
}

/**
 * Accounts awaiting deletion may still sign in, but only to download or delete their data:
 * the Owner of an organization scheduled for deletion, or a user scheduled for deletion.
 * `roleName` is the upper-cased role name used in tokens.
 */
export function getClosureScope(user: User, roleName: string): ClosureScope | null {
  if (user.organization?.deletionScheduledFor) {
    return roleName === 'OWNER' ? 'organization' : null;
  }
  if (user.organization?.status === 'INACTIVE') return null;
  if (user.deletionScheduledFor) return 'user';
  return null;
}

export function isAccessBlockedError(err: unknown): err is Error {
  return err instanceof Error && BLOCK_MESSAGES.has(err.message);
}
