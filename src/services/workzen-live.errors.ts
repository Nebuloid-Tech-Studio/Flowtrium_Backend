import { WorkzenApiError } from './workzen-api.adapter';
import { WorkzenFlowError } from './workzen-connection.service';

/**
 * Everything the browser may be told about a live-screen failure. Each WorkZen error code maps to one fixed
 * code and message, so provider text (which can contain names or ids) never reaches the frontend.
 */
export type LiveErrorCode =
  | 'LIVE_SCREENS_DISABLED'
  | 'NOT_ALLOWED'
  | 'WORKZEN_NOT_CONNECTED'
  | 'SCOPE_MISSING'
  | 'LINK_REQUIRED'
  | 'LINK_LAPSED'
  | 'ALREADY_LINKED'
  | 'LINK_PENDING_APPROVAL'
  | 'LINK_EXPIRED'
  | 'LINK_FAILED'
  | 'REVOCATION_PENDING'
  | 'WORKZEN_OWNER_REQUIRED'
  | 'WORKZEN_OWNER_ALREADY_LINKED'
  | 'MONITORING_POLICY_DISABLED'
  | 'POLICY_FORBIDS_VIEWING'
  | 'EMPLOYEE_MONITORING_DISABLED'
  | 'EMPLOYEE_ACKNOWLEDGEMENT_REQUIRED'
  | 'EMPLOYEE_NOT_AVAILABLE'
  | 'EMPLOYEE_APP_OFFLINE'
  | 'EMPLOYEE_APP_OUTDATED'
  | 'EMPLOYEE_NOT_TRACKING'
  | 'SESSION_IN_USE'
  | 'SESSION_NOT_FOUND'
  | 'SESSION_ENDED'
  | 'SESSION_STOPPING'
  | 'INDICATOR_NOT_CONFIRMED'
  | 'INVALID_REQUEST'
  | 'RATE_LIMITED'
  | 'WORKZEN_LIVE_DISABLED'
  | 'WORKZEN_UNAVAILABLE'
  | 'WORKZEN_ERROR';

export class LiveScreensError extends Error {
  constructor(
    public readonly code: LiveErrorCode,
    public readonly status: number,
    message: string,
    public readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'LiveScreensError';
  }
}

interface Mapped {
  status: number;
  code: LiveErrorCode;
  message: string;
}

const BY_WORKZEN_CODE: Record<string, Mapped> = {
  VIEWER_LINK_REQUIRED: { status: 409, code: 'LINK_REQUIRED', message: 'Link your WorkZen owner account first.' },
  VIEWER_LINK_LEASE_EXPIRED: { status: 409, code: 'LINK_LAPSED', message: 'The WorkZen link is being refreshed. Try again in a moment.' },
  VIEWER_LINK_OWNER_REQUIRED: { status: 403, code: 'WORKZEN_OWNER_REQUIRED', message: 'Only a WorkZen owner can be linked for live screens.' },
  VIEWER_LINK_NOT_APPROVED: { status: 409, code: 'LINK_PENDING_APPROVAL', message: 'The WorkZen owner has not approved the link yet.' },
  VIEWER_LINK_REQUEST_USED: { status: 410, code: 'LINK_EXPIRED', message: 'This link request has expired. Start again.' },
  VIEWER_LINK_REQUEST_EXPIRED: { status: 410, code: 'LINK_EXPIRED', message: 'This link request has expired. Start again.' },
  VIEWER_LINK_REQUEST_NOT_FOUND: { status: 410, code: 'LINK_EXPIRED', message: 'This link request has expired. Start again.' },
  INVALID_CODE_VERIFIER: { status: 409, code: 'LINK_FAILED', message: 'The link could not be completed. Start again.' },
  WORKZEN_USER_ALREADY_LINKED: { status: 409, code: 'WORKZEN_OWNER_ALREADY_LINKED', message: 'This WorkZen owner is already linked to another Flowtrium account.' },
  VIEWER_LINK_TOO_MANY_PENDING: { status: 429, code: 'RATE_LIMITED', message: 'Too many link requests. Try again shortly.' },
  SCREEN_LIVE_POLICY_DISABLED: { status: 403, code: 'MONITORING_POLICY_DISABLED', message: 'Live screen viewing is switched off in WorkZen for this organization.' },
  SCREEN_LIVE_ROLE_NOT_ALLOWED: { status: 403, code: 'POLICY_FORBIDS_VIEWING', message: 'The WorkZen monitoring policy does not allow owners to view live screens.' },
  PERMISSION_DENIED: { status: 403, code: 'POLICY_FORBIDS_VIEWING', message: 'The WorkZen monitoring policy does not allow this.' },
  EMPLOYEE_MONITORING_POLICY_DISABLED: { status: 403, code: 'EMPLOYEE_MONITORING_DISABLED', message: 'Screen monitoring is switched off for this employee.' },
  SCREENSHOT_POLICY_ACKNOWLEDGEMENT_REQUIRED: { status: 409, code: 'EMPLOYEE_ACKNOWLEDGEMENT_REQUIRED', message: 'The employee has not yet acknowledged the monitoring policy.' },
  EMPLOYEE_NOT_MAPPED: { status: 404, code: 'EMPLOYEE_NOT_AVAILABLE', message: 'This employee is not available for live viewing.' },
  EMPLOYEE_NOT_FOUND: { status: 404, code: 'EMPLOYEE_NOT_AVAILABLE', message: 'This employee is not available for live viewing.' },
  SCREEN_LIVE_AGENT_OFFLINE: { status: 409, code: 'EMPLOYEE_APP_OFFLINE', message: 'The employee\'s desktop app is not connected.' },
  SCREEN_LIVE_INDICATOR_UNSUPPORTED: { status: 409, code: 'EMPLOYEE_APP_OUTDATED', message: 'The employee\'s desktop app must be updated before their screen can be viewed.' },
  SCREEN_LIVE_TIME_SESSION_ENDED: { status: 409, code: 'EMPLOYEE_NOT_TRACKING', message: 'The employee is not tracking time right now.' },
  NO_ELIGIBLE_SCREEN_LIVE_SESSION: { status: 409, code: 'EMPLOYEE_NOT_TRACKING', message: 'The employee is not tracking time right now.' },
  INVALID_SCREEN_LIVE_AGENT: { status: 409, code: 'EMPLOYEE_APP_OFFLINE', message: 'The employee\'s desktop app is not available.' },
  SCREEN_LIVE_SESSION_IN_USE: { status: 409, code: 'SESSION_IN_USE', message: 'A live session is already running for this employee.' },
  SCREEN_LIVE_SESSION_NOT_FOUND: { status: 404, code: 'SESSION_NOT_FOUND', message: 'Live session not found.' },
  SCREEN_LIVE_SESSION_FOREIGN: { status: 404, code: 'SESSION_NOT_FOUND', message: 'Live session not found.' },
  SCREEN_LIVE_SESSION_ENDED: { status: 409, code: 'SESSION_ENDED', message: 'This live session has ended.' },
  SCREEN_LIVE_SESSION_NOT_ACTIVE: { status: 409, code: 'SESSION_ENDED', message: 'This live session has ended.' },
  SCREEN_LIVE_INDICATOR_NOT_CONFIRMED: { status: 409, code: 'INDICATOR_NOT_CONFIRMED', message: 'Waiting for the employee\'s screen indicator to appear.' },
  LIVE_SCREENS_DISABLED: { status: 503, code: 'WORKZEN_LIVE_DISABLED', message: 'Live screens are not enabled on the WorkZen side.' },
  INTEGRATION_SCOPE_DENIED: { status: 403, code: 'SCOPE_MISSING', message: 'Reconnect WorkZen with live-screen permission.' },
  VALIDATION_ERROR: { status: 400, code: 'INVALID_REQUEST', message: 'The request was not valid.' },
};

const BY_REASON: Record<string, Mapped> = {
  not_connected: { status: 409, code: 'WORKZEN_NOT_CONNECTED', message: 'WorkZen is not connected for this organization.' },
  reauth_required: { status: 409, code: 'WORKZEN_NOT_CONNECTED', message: 'WorkZen needs to be reconnected.' },
  insufficient_scope: { status: 403, code: 'SCOPE_MISSING', message: 'Reconnect WorkZen with live-screen permission.' },
  employee_not_mapped: { status: 404, code: 'EMPLOYEE_NOT_AVAILABLE', message: 'This employee is not available for live viewing.' },
  rate_limited: { status: 429, code: 'RATE_LIMITED', message: 'WorkZen is busy. Try again shortly.' },
  provider_unavailable: { status: 502, code: 'WORKZEN_UNAVAILABLE', message: 'WorkZen could not be reached. Try again.' },
  client_rejected: { status: 502, code: 'WORKZEN_ERROR', message: 'WorkZen refused the request.' },
};

const GENERIC: Mapped = { status: 502, code: 'WORKZEN_ERROR', message: 'WorkZen could not complete the request.' };

/**
 * Converts anything WorkZen-related into a LiveScreensError with a fixed code and message. Returns null for
 * errors that are not WorkZen failures, so the caller can pass those on unchanged.
 */
export function toLiveScreensError(err: unknown): LiveScreensError | null {
  if (err instanceof LiveScreensError) return err;

  let workzenCode: string | null = null;
  let reason: string | null = null;
  let retryAfterMs: number | null = null;
  if (err instanceof WorkzenFlowError) {
    workzenCode = err.workzenCode;
    reason = err.reason;
    retryAfterMs = err.retryAfterMs;
  } else if (err instanceof WorkzenApiError) {
    workzenCode = err.workzenCode;
    retryAfterMs = err.retryAfterMs;
    reason = err.kind === 'RATE_LIMITED' ? 'rate_limited'
      : err.kind === 'INSUFFICIENT_SCOPE' ? 'insufficient_scope'
      : err.kind === 'EMPLOYEE_NOT_MAPPED' ? 'employee_not_mapped'
      : err.kind === 'NETWORK' || err.kind === 'TIMEOUT' || err.kind === 'INVALID_RESPONSE' ? 'provider_unavailable'
      : err.kind === 'CONNECTION_REVOKED' || err.kind === 'ACCESS_TOKEN_REJECTED' ? 'reauth_required'
      : null;
  } else {
    return null;
  }

  // A specific WorkZen code wins; otherwise the broader reason decides.
  const mapped = (workzenCode && BY_WORKZEN_CODE[workzenCode]) || (reason && BY_REASON[reason]) || GENERIC;
  return new LiveScreensError(mapped.code, mapped.status, mapped.message, retryAfterMs);
}
