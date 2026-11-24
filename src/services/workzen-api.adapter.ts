import { getWorkzenOAuthConfig, WorkzenOAuthConfig } from '../config/workzen.config';

/**
 * The only module that talks to WorkZen. Paths and response shapes below were verified against the
 * running WorkZen backend (feat/backend-integrations @ 17aba9c). Every WorkZen value is passed through
 * unchanged: Flowtrium never recalculates working time, breaks or totals.
 *
 * Paths marked "relative" are appended to WORKZEN_API_BASE_URL, which already ends in /api/v1.
 * The token endpoint comes from WORKZEN_TOKEN_URL.
 */
export const WORKZEN_PATHS = {
  revoke: '/integrations/oauth/revoke',
  employees: '/integration/v1/employees',
  employeeMatch: '/integration/v1/employees/match',
  attendanceStatus: '/integration/v1/attendance/status',
  attendanceSessions: '/integration/v1/attendance/sessions',
  attendanceSummary: '/integration/v1/attendance/summary',
  attendanceIdle: '/integration/v1/attendance/idle',
  leaveBalances: '/integration/v1/leave/balances',
  leaveRequests: '/integration/v1/leave/requests',
  holidays: '/integration/v1/holidays',
  corrections: '/integration/v1/corrections',
  webhooks: '/integration/v1/webhooks',
  // Live screens (scope screens:live). Contract: WorkZen feature/flowtrium-live-screens @ 5007799.
  viewerLinkRequests: '/integration/v1/viewer-links/requests',
  viewerLinkUsers: '/integration/v1/viewer-links/users',
  liveEmployees: '/integration/v1/screen-live/employees',
  liveSessions: '/integration/v1/screen-live/sessions',
} as const;

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 5_000;
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

/**
 * Flowtrium's own categories. Each WorkZen error code maps to exactly one category, so callers branch
 * on categories and never on raw provider text. Unknown 401s are NOT transient.
 */
export type WorkzenErrorKind =
  | 'NETWORK'
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'INVALID_GRANT'
  | 'REFRESH_TOKEN_REUSED'
  | 'INVALID_CLIENT'
  | 'ACCESS_TOKEN_EXPIRED'
  | 'ACCESS_TOKEN_REJECTED'
  | 'CONNECTION_REVOKED'
  | 'INSUFFICIENT_SCOPE'
  | 'EMPLOYEE_NOT_MAPPED'
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'HTTP_ERROR'
  | 'INVALID_RESPONSE'
  | 'CONFIG';

/**
 * Carries a category, the HTTP status and WorkZen's requestId for diagnostics. Never carries tokens,
 * secrets or WorkZen's message text, which can include user data.
 */
export class WorkzenApiError extends Error {
  constructor(
    public readonly kind: WorkzenErrorKind,
    public readonly status: number | null = null,
    public readonly requestId: string | null = null,
    public readonly workzenCode: string | null = null,
    public readonly retryAfterMs: number | null = null,
  ) {
    super(`WorkZen ${kind}${status ? ` (HTTP ${status})` : ''}${requestId ? ` [request ${requestId}]` : ''}`);
    this.name = 'WorkzenApiError';
  }
}

/** A WorkZen connection as returned by the token exchange. */
export interface WorkzenConnectionInfo {
  id: string;
  organizationId: string;
  externalOrganizationId: string;
  status: string;
}

export interface WorkzenTokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scope: string | null;
  connection: WorkzenConnectionInfo | null;
}

export interface WorkzenEmployeeRow {
  id: string;
  connectionId: string;
  externalEmployeeId: string;
  externalEmployeeEmail: string | null;
  status: string;
  matchMethod: string | null;
  conflictReason: string | null;
  employee: { id: string; name: string; email: string } | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkzenPage {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

function backoffMs(attempt: number): number {
  return Math.min(250 * 2 ** attempt, MAX_RETRY_WAIT_MS);
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS);
  return null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    throw new WorkzenApiError(aborted ? 'TIMEOUT' : 'NETWORK');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends a request. Only idempotent requests retry transient failures: GET reads and revocation.
 * Token exchanges and refreshes never retry, because codes are single-use and refresh tokens rotate.
 */
async function sendRequest(url: string, init: RequestInit, retry: boolean): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const canRetry = retry && attempt < MAX_RETRIES;
    let res: Response;
    try {
      res = await fetchWithTimeout(url, init);
    } catch (err) {
      if (canRetry && err instanceof WorkzenApiError && (err.kind === 'TIMEOUT' || err.kind === 'NETWORK')) {
        await sleep(backoffMs(attempt));
        continue;
      }
      throw err;
    }
    if (RETRYABLE_STATUSES.has(res.status) && canRetry) {
      await sleep(parseRetryAfter(res.headers.get('retry-after')) ?? backoffMs(attempt));
      continue;
    }
    return res;
  }
}

/**
 * Maps a WorkZen error body to a Flowtrium category. Reads `error.code` (WorkZen's documented shape),
 * and keeps `requestId` for diagnostics. A 401 with an unknown code is rejected, not retried.
 */
export function classifyWorkzenError(status: number, body: unknown, retryAfterMs: number | null): WorkzenApiError {
  const envelope = (body ?? {}) as { error?: { code?: unknown }; requestId?: unknown };
  const code = typeof envelope.error?.code === 'string' ? envelope.error.code : null;
  const requestId = typeof envelope.requestId === 'string' ? envelope.requestId : null;

  const kind = ((): WorkzenErrorKind => {
    switch (code) {
      case 'INVALID_GRANT': return 'INVALID_GRANT';
      case 'REFRESH_TOKEN_REUSED': return 'REFRESH_TOKEN_REUSED';
      case 'INVALID_CLIENT':
      case 'INTEGRATION_CLIENT_DISABLED': return 'INVALID_CLIENT';
      case 'INTEGRATION_TOKEN_EXPIRED': return 'ACCESS_TOKEN_EXPIRED';
      case 'INTEGRATION_TOKEN_INVALID':
      case 'INTEGRATION_TOKEN_REQUIRED': return 'ACCESS_TOKEN_REJECTED';
      case 'INTEGRATION_REVOKED':
      case 'INTEGRATION_DISCONNECTED':
      case 'CONNECTION_REVOKED':
      case 'CONNECTION_DISCONNECTED':
      case 'CONNECTION_INACTIVE':
      case 'INTEGRATION_CONNECTION_INACTIVE':
      case 'CLIENT_REVOKED': return 'CONNECTION_REVOKED';
      case 'INTEGRATION_SCOPE_DENIED': return 'INSUFFICIENT_SCOPE';
      case 'EMPLOYEE_NOT_MAPPED': return 'EMPLOYEE_NOT_MAPPED';
      case 'RATE_LIMITED': return 'RATE_LIMITED';
      case 'INVALID_REQUEST':
      case 'VALIDATION_ERROR':
      case 'INVALID_SCOPE':
      case 'INVALID_REDIRECT_URI': return 'INVALID_REQUEST';
      default: break;
    }
    if (status === 429) return 'RATE_LIMITED';
    if (status === 404) return 'NOT_FOUND';
    if (status === 401) return 'ACCESS_TOKEN_REJECTED';
    if (status === 400) return 'INVALID_REQUEST';
    return 'HTTP_ERROR';
  })();

  return new WorkzenApiError(kind, status, requestId, code, retryAfterMs);
}

async function readJson(res: Response): Promise<unknown> {
  return res.json().catch(() => null);
}

function requireString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function toTokenSet(json: Record<string, unknown>): WorkzenTokenSet {
  const accessToken = requireString(json.access_token);
  if (!accessToken) throw new WorkzenApiError('INVALID_RESPONSE');
  const expiresIn = typeof json.expires_in === 'number' ? json.expires_in : null;
  const conn = json.connection as Record<string, unknown> | undefined;
  const connection = conn
    && requireString(conn.id)
    && requireString(conn.organization_id)
    && requireString(conn.external_organization_id)
    ? {
        id: String(conn.id),
        organizationId: String(conn.organization_id),
        externalOrganizationId: String(conn.external_organization_id),
        status: typeof conn.status === 'string' ? conn.status : '',
      }
    : null;
  return {
    accessToken,
    refreshToken: requireString(json.refresh_token),
    expiresAt: expiresIn !== null ? new Date(Date.now() + expiresIn * 1000) : null,
    scope: typeof json.scope === 'string' ? json.scope : null,
    connection,
  };
}

async function postToken(params: Record<string, string>, config: WorkzenOAuthConfig): Promise<WorkzenTokenSet> {
  const body = new URLSearchParams({ ...params, client_id: config.clientId, client_secret: config.clientSecret });
  const res = await sendRequest(
    config.tokenUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    },
    false,
  );
  if (!res.ok) {
    throw classifyWorkzenError(res.status, await readJson(res), parseRetryAfter(res.headers.get('retry-after')));
  }
  const json = (await readJson(res)) as Record<string, unknown> | null;
  if (!json) throw new WorkzenApiError('INVALID_RESPONSE', res.status);
  return toTokenSet(json);
}

/**
 * Exchanges the one-time code. external_organization_id is required by WorkZen and must be the
 * Flowtrium organization the authorisation was started for.
 */
export async function exchangeAuthorizationCode(
  code: string,
  codeVerifier: string,
  externalOrganizationId: string,
): Promise<WorkzenTokenSet> {
  const config = getWorkzenOAuthConfig();
  return postToken(
    {
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      redirect_uri: config.callbackUrl,
      external_organization_id: externalOrganizationId,
    },
    config,
  );
}

export async function refreshAccessToken(refreshToken: string): Promise<WorkzenTokenSet> {
  const config = getWorkzenOAuthConfig();
  return postToken({ grant_type: 'refresh_token', refresh_token: refreshToken }, config);
}

/**
 * Revokes a token at WorkZen. Revoking a refresh token also ends its access token. WorkZen answers
 * 200 for unknown or already-revoked tokens, so retrying is safe.
 */
export async function revokeRemote(token: string, tokenTypeHint: 'refresh_token' | 'access_token'): Promise<void> {
  const config = getWorkzenOAuthConfig();
  const body = new URLSearchParams({
    token,
    token_type_hint: tokenTypeHint,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });
  const res = await sendRequest(
    `${config.apiBaseUrl}${WORKZEN_PATHS.revoke}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    },
    true,
  );
  if (!res.ok) {
    throw classifyWorkzenError(res.status, await readJson(res), parseRetryAfter(res.headers.get('retry-after')));
  }
}

async function getJson<T>(path: string, accessToken: string, query: Record<string, string | number | undefined>): Promise<T> {
  const config = getWorkzenOAuthConfig();
  const url = new URL(`${config.apiBaseUrl}${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }
  const res = await sendRequest(
    url.toString(),
    { method: 'GET', headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } },
    true,
  );
  if (!res.ok) {
    throw classifyWorkzenError(res.status, await readJson(res), parseRetryAfter(res.headers.get('retry-after')));
  }
  const json = await readJson(res);
  if (json === null) throw new WorkzenApiError('INVALID_RESPONSE', res.status);
  return json as T;
}

// ---- Verified data endpoints. Response types mirror the shapes WorkZen returned in testing. ----

export function fetchEmployees(
  accessToken: string,
  options: { page?: number; limit?: number; externalEmployeeId?: string },
): Promise<{ data: WorkzenEmployeeRow[]; meta: WorkzenPage }> {
  return getJson(WORKZEN_PATHS.employees, accessToken, {
    page: options.page,
    limit: options.limit,
    externalEmployeeId: options.externalEmployeeId,
  });
}

export interface WorkzenMatchInput {
  externalEmployeeId: string;
  email: string;
  /** WorkZen treats this as an unproven claim. Flowtrium has no verification, so it always sends false. */
  emailVerified: false;
  displayName?: string;
}

/**
 * Submits Flowtrium employees as suggestions (at most 100 per call). WorkZen stores them as PENDING or
 * CONFLICT. Only a WorkZen owner or admin can link them, and repeating a call is safe.
 */
export async function matchEmployees(
  accessToken: string,
  employees: WorkzenMatchInput[],
): Promise<{ data: WorkzenEmployeeRow[] }> {
  const config = getWorkzenOAuthConfig();
  const res = await sendRequest(
    `${config.apiBaseUrl}${WORKZEN_PATHS.employeeMatch}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ employees }),
    },
    false,
  );
  if (!res.ok) throw classifyWorkzenError(res.status, await readJson(res), parseRetryAfter(res.headers.get('retry-after')));
  const json = (await readJson(res)) as { data?: WorkzenEmployeeRow[] } | null;
  if (!Array.isArray(json?.data)) throw new WorkzenApiError('INVALID_RESPONSE', res.status);
  return { data: json.data };
}

export interface WorkzenAttendanceStatus {
  externalEmployeeId: string;
  employee: { id: string; name: string; email: string } | null;
  status: string;
  session: unknown | null;
  serverTime: string;
}

export function fetchAttendanceStatus(
  accessToken: string,
  externalEmployeeId: string,
): Promise<{ data: WorkzenAttendanceStatus }> {
  return getJson(WORKZEN_PATHS.attendanceStatus, accessToken, { externalEmployeeId });
}

export function fetchAttendanceSessions(
  accessToken: string,
  options: { from: string; to: string; externalEmployeeId?: string; page?: number; limit?: number },
): Promise<{ data: unknown[]; meta: WorkzenPage; from: string; to: string; timezone: string }> {
  return getJson(WORKZEN_PATHS.attendanceSessions, accessToken, { ...options });
}

export function fetchAttendanceSummary(
  accessToken: string,
  options: { from: string; to: string; externalEmployeeId?: string; period: 'daily' | 'monthly' },
): Promise<{ data: unknown }> {
  return getJson(WORKZEN_PATHS.attendanceSummary, accessToken, { ...options });
}

/** Idle time exists only in WorkZen's API, so this is passed through as supplied. */
export function fetchAttendanceIdle(
  accessToken: string,
  options: { from: string; to: string; externalEmployeeId?: string },
): Promise<{ data: unknown }> {
  return getJson(WORKZEN_PATHS.attendanceIdle, accessToken, { ...options });
}

export interface WorkzenLeaveBalance {
  id: string;
  leaveTypeId: string;
  periodStart: string;
  periodEnd: string;
  availableBalance: number;
  breakdown: {
    entitled: number;
    accrued: number;
    adjustments: number;
    carriedForward: number;
    approvedConsumed: number;
    pendingReserved: number;
    available: number;
  };
  leaveType?: { id: string; name: string; isPaid: boolean; requiresBalance: boolean };
}

export interface WorkzenLeaveBalancesResponse {
  externalEmployeeId: string;
  employee: { id: string; name: string; email: string } | null;
  timezone: string;
  balances: WorkzenLeaveBalance[];
}

export interface WorkzenLeaveRequest {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  startHalfDay: boolean;
  endHalfDay: boolean;
  units: number;
  reason: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'CANCELLATION_REQUESTED';
  submittedAt: string;
  reviewedAt: string | null;
  reviewerNote: string | null;
  rejectionReason: string | null;
  cancellationReason: string | null;
  leaveType?: { id: string; name: string; isPaid: boolean; requiresBalance: boolean };
}

/** Required (not optional), unlike attendance: this only ever requests one mapped employee's own data. */
export function fetchLeaveBalances(
  accessToken: string,
  options: { externalEmployeeId: string; leaveTypeId?: string },
): Promise<{ data: WorkzenLeaveBalancesResponse }> {
  return getJson(WORKZEN_PATHS.leaveBalances, accessToken, { ...options });
}

export function fetchLeaveRequests(
  accessToken: string,
  options: {
    externalEmployeeId: string;
    leaveTypeId?: string;
    status?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  },
): Promise<{ data: WorkzenLeaveRequest[]; meta: WorkzenPage; externalEmployeeId: string }> {
  return getJson(WORKZEN_PATHS.leaveRequests, accessToken, { ...options });
}

export interface WorkzenHoliday {
  id: string;
  holidayDate: string;
  name: string;
  category: string;
  duration: string;
  description: string | null;
}

export interface WorkzenHolidaysResponse {
  externalEmployeeId: string;
  employee: { id: string; name: string; email: string } | null;
  timezone: string;
  from: string;
  to: string;
  holidays: WorkzenHoliday[];
}

/** Required (not optional), unlike attendance: this only ever requests one mapped employee's own applicable holidays. */
export function fetchHolidays(
  accessToken: string,
  options: { externalEmployeeId: string; from: string; to: string },
): Promise<{ data: WorkzenHolidaysResponse }> {
  return getJson(WORKZEN_PATHS.holidays, accessToken, { ...options });
}

export interface WorkzenCorrectionBreak {
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
}

export interface WorkzenCorrection {
  id: string;
  requestType: 'CREATE_SESSION' | 'UPDATE_SESSION';
  workDate: string;
  requestedStartedAt: string;
  requestedEndedAt: string;
  requestedBreaks: WorkzenCorrectionBreak[];
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewedAt: string | null;
  reviewerNote: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

/** Required (not optional): this only ever requests one mapped employee's own correction history. */
export function fetchCorrections(
  accessToken: string,
  options: {
    externalEmployeeId: string;
    status?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  },
): Promise<{
  externalEmployeeId: string;
  employee: { id: string; name: string; email: string } | null;
  data: WorkzenCorrection[];
  meta: WorkzenPage;
}> {
  return getJson(WORKZEN_PATHS.corrections, accessToken, { ...options });
}

/** Webhook subscription management. Requires the webhooks:manage scope. */
export async function createWebhookSubscription(
  accessToken: string,
  body: { url: string; eventTypes: readonly string[] },
): Promise<{ data: { subscription: { id: string; status: string }; secret: string } }> {
  const config = getWorkzenOAuthConfig();
  const res = await sendRequest(
    `${config.apiBaseUrl}${WORKZEN_PATHS.webhooks}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    },
    false,
  );
  if (!res.ok) throw classifyWorkzenError(res.status, await readJson(res), parseRetryAfter(res.headers.get('retry-after')));
  const json = (await readJson(res)) as { data?: { subscription?: { id?: unknown }; secret?: unknown } } | null;
  if (!requireString(json?.data?.subscription?.id) || !requireString(json?.data?.secret)) {
    throw new WorkzenApiError('INVALID_RESPONSE', res.status);
  }
  return json as { data: { subscription: { id: string; status: string }; secret: string } };
}

export async function deleteWebhookSubscription(accessToken: string, subscriptionId: string): Promise<void> {
  const config = getWorkzenOAuthConfig();
  const res = await sendRequest(
    `${config.apiBaseUrl}${WORKZEN_PATHS.webhooks}/${encodeURIComponent(subscriptionId)}`,
    { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } },
    true,
  );
  if (!res.ok && res.status !== 404) {
    throw classifyWorkzenError(res.status, await readJson(res), parseRetryAfter(res.headers.get('retry-after')));
  }
}

// ---- Live screens (scope screens:live) ----
//
// Shapes below are the contract in WorkZen's INTEGRATION_LIVE_SCREENS.md. Responses are validated and
// copied field by field, so nothing unexpected from WorkZen reaches a caller. Tickets, PKCE verifiers
// and approval URLs pass through unchanged and are never logged here.
//
// Retry policy: only idempotent calls retry transient failures (reads, revoking a link, stopping a
// session). Creating or completing a link, starting a session and issuing a ticket never retry, because
// the first attempt may already have taken effect and a ticket is single-use.

export interface WorkzenViewerLinkRequest {
  requestId: string;
  approvalUrl: string;
  expiresAt: string;
}

export interface WorkzenViewerLinkView {
  id: string;
  externalUserId: string;
  externalUserLabel: string;
  status: string;
  linkedAt: string;
  revokedAt: string | null;
  workzenUser: { id: string; name: string } | null;
}

export interface WorkzenLiveEmployee {
  externalEmployeeId: string;
  displayName: string | null;
  availability: string;
}

export interface WorkzenLiveSession {
  id: string;
  status: string;
  externalEmployeeId: string | null;
  startedAt: string;
  expiresAt: string;
  endedAt: string | null;
  terminationReason: string | null;
  indicator: { required: boolean; confirmed: boolean; confirmedAt: string | null };
}

export interface WorkzenLiveTicket {
  ticket: string;
  expiresAt: string;
  websocketPath: string;
  viewerId: string;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function requireData(json: unknown, status: number | null = null): Json {
  const data = isObject(json) ? json.data : null;
  if (!isObject(data)) throw new WorkzenApiError('INVALID_RESPONSE', status);
  return data;
}

async function sendJson(
  method: 'POST' | 'DELETE',
  path: string,
  accessToken: string,
  body: unknown,
  retry: boolean,
): Promise<unknown> {
  const config = getWorkzenOAuthConfig();
  const res = await sendRequest(
    `${config.apiBaseUrl}${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    },
    retry,
  );
  if (!res.ok) throw classifyWorkzenError(res.status, await readJson(res), parseRetryAfter(res.headers.get('retry-after')));
  const json = await readJson(res);
  if (json === null) throw new WorkzenApiError('INVALID_RESPONSE', res.status);
  return json;
}

function toViewerLinkView(raw: unknown): WorkzenViewerLinkView {
  if (!isObject(raw)) throw new WorkzenApiError('INVALID_RESPONSE');
  const id = asString(raw.id);
  const externalUserId = asString(raw.externalUserId);
  const status = asString(raw.status);
  const linkedAt = asString(raw.linkedAt);
  if (!id || !externalUserId || !status || !linkedAt) throw new WorkzenApiError('INVALID_RESPONSE');
  const user = isObject(raw.workzenUser) && asString(raw.workzenUser.id)
    ? { id: String(raw.workzenUser.id), name: asNullableString(raw.workzenUser.name) ?? '' }
    : null;
  return {
    id,
    externalUserId,
    externalUserLabel: asNullableString(raw.externalUserLabel) ?? '',
    status,
    linkedAt,
    revokedAt: asNullableString(raw.revokedAt),
    workzenUser: user,
  };
}

function toLiveSession(raw: unknown): WorkzenLiveSession {
  if (!isObject(raw)) throw new WorkzenApiError('INVALID_RESPONSE');
  const id = asString(raw.id);
  const status = asString(raw.status);
  const startedAt = asString(raw.startedAt);
  const expiresAt = asString(raw.expiresAt);
  const indicator = raw.indicator;
  if (!id || !status || !startedAt || !expiresAt || !isObject(indicator) || typeof indicator.confirmed !== 'boolean') {
    throw new WorkzenApiError('INVALID_RESPONSE');
  }
  return {
    id,
    status,
    externalEmployeeId: asNullableString(raw.externalEmployeeId),
    startedAt,
    expiresAt,
    endedAt: asNullableString(raw.endedAt),
    terminationReason: asNullableString(raw.terminationReason),
    indicator: {
      required: indicator.required !== false,
      confirmed: indicator.confirmed,
      confirmedAt: asNullableString(indicator.confirmedAt),
    },
  };
}

/** Asks WorkZen for a one-time approval link for this Flowtrium Owner. The URL is returned exactly as received. */
export async function createViewerLinkRequest(
  accessToken: string,
  body: { externalUserId: string; externalUserLabel: string; externalOrganizationLabel: string; codeChallenge: string },
): Promise<WorkzenViewerLinkRequest> {
  const json = await sendJson('POST', WORKZEN_PATHS.viewerLinkRequests, accessToken, body, false);
  const data = requireData(json);
  const requestId = asString(data.requestId);
  const approvalUrl = asString(data.approvalUrl);
  const expiresAt = asString(data.expiresAt);
  if (!requestId || !approvalUrl || !expiresAt) throw new WorkzenApiError('INVALID_RESPONSE');
  try {
    const parsed = new URL(approvalUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('scheme');
  } catch {
    throw new WorkzenApiError('INVALID_RESPONSE');
  }
  return { requestId, approvalUrl, expiresAt };
}

export async function completeViewerLinkRequest(
  accessToken: string,
  requestId: string,
  codeVerifier: string,
): Promise<WorkzenViewerLinkView> {
  const json = await sendJson(
    'POST',
    `${WORKZEN_PATHS.viewerLinkRequests}/${encodeURIComponent(requestId)}/complete`,
    accessToken,
    { codeVerifier },
    false,
  );
  return toViewerLinkView(requireData(json));
}

export async function fetchViewerLinkStatus(
  accessToken: string,
  externalUserId: string,
): Promise<{ linked: boolean; link: WorkzenViewerLinkView | null }> {
  const json = await getJson<unknown>(`${WORKZEN_PATHS.viewerLinkUsers}/${encodeURIComponent(externalUserId)}`, accessToken, {});
  const data = requireData(json);
  if (typeof data.linked !== 'boolean') throw new WorkzenApiError('INVALID_RESPONSE');
  return { linked: data.linked, link: data.link ? toViewerLinkView(data.link) : null };
}

/** Withdraws the link at WorkZen, which also ends every live session started through it. Idempotent. */
export async function revokeViewerLink(accessToken: string, externalUserId: string): Promise<{ revoked: boolean }> {
  const json = await sendJson('DELETE', `${WORKZEN_PATHS.viewerLinkUsers}/${encodeURIComponent(externalUserId)}`, accessToken, undefined, true);
  const data = requireData(json);
  return { revoked: data.revoked === true };
}

export async function fetchLiveEmployees(accessToken: string, externalUserId: string): Promise<WorkzenLiveEmployee[]> {
  const json = await getJson<unknown>(WORKZEN_PATHS.liveEmployees, accessToken, { externalUserId });
  const data = isObject(json) ? json.data : null;
  if (!Array.isArray(data)) throw new WorkzenApiError('INVALID_RESPONSE');
  const rows: WorkzenLiveEmployee[] = [];
  for (const item of data) {
    if (!isObject(item)) throw new WorkzenApiError('INVALID_RESPONSE');
    const externalEmployeeId = asString(item.externalEmployeeId);
    const availability = asString(item.availability);
    if (!externalEmployeeId || !availability) throw new WorkzenApiError('INVALID_RESPONSE');
    rows.push({ externalEmployeeId, displayName: asNullableString(item.displayName), availability });
  }
  return rows;
}

export async function startLiveSession(
  accessToken: string,
  body: { externalUserId: string; externalEmployeeId: string },
): Promise<{ session: WorkzenLiveSession; reused: boolean }> {
  const json = await sendJson('POST', WORKZEN_PATHS.liveSessions, accessToken, body, false);
  const data = requireData(json);
  return { session: toLiveSession(data.session), reused: data.reused === true };
}

export async function fetchLiveSession(accessToken: string, sessionId: string, externalUserId: string): Promise<WorkzenLiveSession> {
  const json = await getJson<unknown>(`${WORKZEN_PATHS.liveSessions}/${encodeURIComponent(sessionId)}`, accessToken, { externalUserId });
  return toLiveSession(requireData(json));
}

/** Single-use, about 60 seconds. WorkZen refuses it until the employee's indicator is confirmed. */
export async function issueLiveTicket(accessToken: string, sessionId: string, externalUserId: string): Promise<WorkzenLiveTicket> {
  const json = await sendJson(
    'POST',
    `${WORKZEN_PATHS.liveSessions}/${encodeURIComponent(sessionId)}/viewer-tickets`,
    accessToken,
    { externalUserId },
    false,
  );
  const data = requireData(json);
  const ticket = asString(data.ticket);
  const expiresAt = asString(data.expiresAt);
  const websocketPath = asString(data.websocketPath);
  const viewerId = asString(data.viewerId);
  if (!ticket || !expiresAt || !websocketPath || !viewerId || !websocketPath.startsWith('/')) {
    throw new WorkzenApiError('INVALID_RESPONSE');
  }
  return { ticket, expiresAt, websocketPath, viewerId };
}

export async function stopLiveSession(
  accessToken: string,
  sessionId: string,
  externalUserId: string,
): Promise<{ session: WorkzenLiveSession; stopped: boolean }> {
  const json = await sendJson(
    'POST',
    `${WORKZEN_PATHS.liveSessions}/${encodeURIComponent(sessionId)}/stop`,
    accessToken,
    { externalUserId },
    true,
  );
  const data = requireData(json);
  return { session: toLiveSession(data.session), stopped: data.stopped === true };
}

/**
 * Renews the lease on a link. WorkZen ends every live session started through a link whose lease lapses, so this
 * is what keeps Flowtrium's sessions alive, and what bounds them if Flowtrium stops being able to say so. Safe to
 * repeat, so transient failures retry.
 */
export async function renewViewerLink(
  accessToken: string,
  externalUserId: string,
): Promise<{ leaseExpiresAt: string; leaseSeconds: number }> {
  const json = await sendJson('POST', `${WORKZEN_PATHS.viewerLinkUsers}/${encodeURIComponent(externalUserId)}/renew`, accessToken, {}, true);
  const data = requireData(json);
  const leaseExpiresAt = asString(data.leaseExpiresAt);
  if (!leaseExpiresAt || typeof data.leaseSeconds !== 'number') throw new WorkzenApiError('INVALID_RESPONSE');
  return { leaseExpiresAt, leaseSeconds: data.leaseSeconds };
}
