import crypto from 'crypto';
import { fetchLiveEmployees } from '../services/workzen-api.adapter';
import { WorkzenFlowError } from '../services/workzen-connection.service';
import { LiveScreensError, toLiveScreensError } from '../services/workzen-live.errors';

// Contract tests for live screens. WorkZen is mocked with the request and response shapes from WorkZen's
// INTEGRATION_LIVE_SCREENS.md (feature/flowtrium-live-screens @ 5007799). UNTESTED against a real WorkZen.

// The error-mapping tests use the static imports above. The mapper reaches the connection service, and through it
// Sequelize and every model; importing it inside a test reloads all of that after resetModules, inside the test's own
// time limit. What these tests use reads the WorkZen settings and fetch only when called, so one load is enough.

const ORIGINAL_ENV = process.env;
const ORIGINAL_FETCH = global.fetch;
const BASE = 'https://api.workzen.example.test/api/v1';
const TOKEN = 'wziat_live_access_token';

beforeEach(() => {
  jest.resetModules();
  process.env = {
    ...ORIGINAL_ENV,
    WORKZEN_API_BASE_URL: BASE,
    WORKZEN_AUTHORIZE_URL: `${BASE}/integrations/oauth/authorize`,
    WORKZEN_TOKEN_URL: `${BASE}/integrations/oauth/token`,
    WORKZEN_CLIENT_ID: 'wzc_test_client_id',
    WORKZEN_CLIENT_SECRET: 'test-client-secret-value-0000',
    WORKZEN_CALLBACK_URL: 'https://flowtrium.example.test/api/organization/workzen/callback',
    WORKZEN_ENCRYPTION_KEY: 'a'.repeat(64),
  };
});

afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = ORIGINAL_FETCH;
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function mockFetch(...responses: Response[]): jest.Mock {
  const fn = jest.fn();
  for (const response of responses) fn.mockResolvedValueOnce(response);
  fn.mockResolvedValue(json({ error: { code: 'UNEXPECTED_EXTRA_CALL' } }, 500));
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

type Call = [string, RequestInit];
const callAt = (fn: jest.Mock, index = 0): Call => fn.mock.calls[index] as Call;
const sentBody = (call: Call): unknown => JSON.parse(call[1].body as string);
const sentHeaders = (call: Call): Record<string, string> => call[1].headers as Record<string, string>;

const sessionBody = (overrides: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  status: 'ACTIVE',
  externalEmployeeId: '42',
  startedAt: '2026-11-24T10:00:00.000Z',
  expiresAt: '2026-11-24T10:15:00.000Z',
  endedAt: null,
  terminationReason: null,
  indicator: { required: true, confirmed: false, confirmedAt: null },
  ...overrides,
});

const linkBody = {
  id: '22222222-2222-4222-8222-222222222222',
  externalUserId: '7',
  externalUserLabel: 'Owner (owner@example.test)',
  status: 'ACTIVE',
  linkedAt: '2026-11-24T10:00:00.000Z',
  revokedAt: null,
  workzenUser: { id: 'u-1', name: 'Priya' },
};

describe('feature switch and interval', () => {
  it('is OFF unless the flag is exactly "true"', async () => {
    const { isLiveScreensEnabled } = await import('../config/workzen-live.config');
    for (const value of [undefined, '', ' ', 'false', '0', '1', 'yes', 'on', 'enabled', 'tru']) {
      expect(isLiveScreensEnabled({ WORKZEN_LIVE_SCREENS_ENABLED: value } as NodeJS.ProcessEnv)).toBe(false);
    }
    expect(isLiveScreensEnabled({ WORKZEN_LIVE_SCREENS_ENABLED: 'true' } as NodeJS.ProcessEnv)).toBe(true);
    expect(isLiveScreensEnabled({ WORKZEN_LIVE_SCREENS_ENABLED: ' TRUE ' } as NodeJS.ProcessEnv)).toBe(true);
    expect(isLiveScreensEnabled({} as NodeJS.ProcessEnv)).toBe(false);
  });

  it('keeps the re-check interval between 2 and 15 seconds, default 10', async () => {
    const { liveScreensRevalidateMs, MAX_REVALIDATE_SECONDS } = await import('../config/workzen-live.config');
    const ms = (value: string | undefined) => liveScreensRevalidateMs({ WORKZEN_LIVE_SCREENS_REVALIDATE_SECONDS: value } as NodeJS.ProcessEnv);
    expect(ms(undefined)).toBe(10_000);
    expect(ms('')).toBe(10_000);
    expect(ms('not a number')).toBe(10_000);
    expect(ms('-5')).toBe(10_000);
    expect(ms('0')).toBe(10_000);
    expect(ms('1')).toBe(2_000);
    expect(ms('5')).toBe(5_000);
    expect(ms('15')).toBe(15_000);
    expect(ms('16')).toBe(15_000);
    expect(ms('3600')).toBe(15_000);
    expect(MAX_REVALIDATE_SECONDS).toBe(15);
  });
});

describe('WorkZen live-screen contract', () => {
  it('creates a link request with exactly the documented body, and returns the approval URL untouched', async () => {
    const approvalUrl = `${BASE}/integrations/viewer-links/approve?request=abc#n=NONCE_SECRET_VALUE_1234567890`;
    const fetchMock = mockFetch(json({ data: { requestId: 'req-1', approvalUrl, expiresAt: '2026-11-24T10:10:00.000Z' } }, 201));
    const adapter = await import('../services/workzen-api.adapter');
    const challenge = crypto.createHash('sha256').update('verifier', 'ascii').digest('base64url');

    const result = await adapter.createViewerLinkRequest(TOKEN, {
      externalUserId: '7',
      externalUserLabel: 'Owner (owner@example.test)',
      externalOrganizationLabel: 'Acme',
      codeChallenge: challenge,
    });

    const call = callAt(fetchMock);
    expect(call[0]).toBe(`${BASE}/integration/v1/viewer-links/requests`);
    expect(call[1].method).toBe('POST');
    expect(sentHeaders(call).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(sentHeaders(call)['Content-Type']).toBe('application/json');
    expect(sentBody(call)).toEqual({
      externalUserId: '7',
      externalUserLabel: 'Owner (owner@example.test)',
      externalOrganizationLabel: 'Acme',
      codeChallenge: challenge,
    });
    expect(result).toEqual({ requestId: 'req-1', approvalUrl, expiresAt: '2026-11-24T10:10:00.000Z' });
    expect(result.approvalUrl).toBe(approvalUrl); // fragment and all
  });

  it('refuses an approval URL that is not http(s), instead of passing it to a browser', async () => {
    mockFetch(json({ data: { requestId: 'r', approvalUrl: 'javascript:alert(1)', expiresAt: 'x' } }, 201));
    const adapter = await import('../services/workzen-api.adapter');
    await expect(adapter.createViewerLinkRequest(TOKEN, { externalUserId: '7', externalUserLabel: 'a', externalOrganizationLabel: 'b', codeChallenge: 'c' }))
      .rejects.toMatchObject({ kind: 'INVALID_RESPONSE' });
  });

  it('completes a link with only the verifier, and parses the link', async () => {
    const fetchMock = mockFetch(json({ data: linkBody }));
    const adapter = await import('../services/workzen-api.adapter');
    const link = await adapter.completeViewerLinkRequest(TOKEN, 'req 1/x', 'the-verifier');
    const call = callAt(fetchMock);
    expect(call[0]).toBe(`${BASE}/integration/v1/viewer-links/requests/req%201%2Fx/complete`);
    expect(call[1].method).toBe('POST');
    expect(sentBody(call)).toEqual({ codeVerifier: 'the-verifier' });
    expect(link).toMatchObject({ id: linkBody.id, externalUserId: '7', status: 'ACTIVE', workzenUser: { id: 'u-1', name: 'Priya' } });
  });

  it('renews the lease with an empty body on the documented path, and validates the answer', async () => {
    const fetchMock = mockFetch(
      json({ data: { leaseExpiresAt: '2026-11-24T10:00:45.000Z', leaseSeconds: 45 } }),
      json({ data: { leaseExpiresAt: '2026-11-24T10:00:45.000Z' } }),
    );
    const adapter = await import('../services/workzen-api.adapter');
    expect(await adapter.renewViewerLink(TOKEN, 'a/b')).toEqual({ leaseExpiresAt: '2026-11-24T10:00:45.000Z', leaseSeconds: 45 });
    const call = callAt(fetchMock);
    expect(call[0]).toBe(`${BASE}/integration/v1/viewer-links/users/a%2Fb/renew`);
    expect(call[1].method).toBe('POST');
    expect(sentBody(call)).toEqual({});
    await expect(adapter.renewViewerLink(TOKEN, 'a/b')).rejects.toMatchObject({ kind: 'INVALID_RESPONSE' });
  });

  it('reads link status and withdraws a link, encoding the external user id', async () => {
    const fetchMock = mockFetch(json({ data: { linked: true, link: linkBody } }), json({ data: { revoked: true } }));
    const adapter = await import('../services/workzen-api.adapter');
    expect((await adapter.fetchViewerLinkStatus(TOKEN, 'a/b')).linked).toBe(true);
    expect((await adapter.revokeViewerLink(TOKEN, 'a/b')).revoked).toBe(true);
    expect(callAt(fetchMock, 0)[0]).toBe(`${BASE}/integration/v1/viewer-links/users/a%2Fb`);
    expect(callAt(fetchMock, 0)[1].method).toBe('GET');
    expect(callAt(fetchMock, 1)[0]).toBe(`${BASE}/integration/v1/viewer-links/users/a%2Fb`);
    expect(callAt(fetchMock, 1)[1].method).toBe('DELETE');
  });

  it('lists employees with externalUserId in the query and validates every row', async () => {
    const fetchMock = mockFetch(
      json({ data: [{ externalEmployeeId: '42', displayName: 'Asha', availability: 'AVAILABLE' }] }),
      json({ data: [{ externalEmployeeId: '42' }] }),
    );
    const adapter = await import('../services/workzen-api.adapter');
    expect(await adapter.fetchLiveEmployees(TOKEN, '7')).toEqual([{ externalEmployeeId: '42', displayName: 'Asha', availability: 'AVAILABLE' }]);
    const url = new URL(callAt(fetchMock)[0]);
    expect(url.pathname).toBe('/api/v1/integration/v1/screen-live/employees');
    expect(url.searchParams.get('externalUserId')).toBe('7');
    await expect(adapter.fetchLiveEmployees(TOKEN, '7')).rejects.toMatchObject({ kind: 'INVALID_RESPONSE' });
  });

  it('reads WorkZen employee mappings with page, limit and the exact external id, which is what live screens relies on', async () => {
    const fetchMock = mockFetch(
      json({ data: [{ externalEmployeeId: '42', status: 'ACTIVE' }], meta: { page: 1, limit: 100, total: 1, totalPages: 1 } }),
      json({ data: [], meta: { page: 1, limit: 100, total: 0, totalPages: 0 } }),
    );
    const adapter = await import('../services/workzen-api.adapter');
    const page = await adapter.fetchEmployees(TOKEN, { page: 1, limit: 100, externalEmployeeId: '42' });
    expect(page.data[0]).toMatchObject({ externalEmployeeId: '42', status: 'ACTIVE' });
    expect(page.meta).toEqual({ page: 1, limit: 100, total: 1, totalPages: 1 });
    const url = new URL(callAt(fetchMock)[0]);
    expect(url.pathname).toBe('/api/v1/integration/v1/employees');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('limit')).toBe('100');
    expect(url.searchParams.get('externalEmployeeId')).toBe('42');
    expect(sentHeaders(callAt(fetchMock))).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    expect(await adapter.fetchEmployees(TOKEN, { page: 1, limit: 100, externalEmployeeId: 'missing' }))
      .toEqual({ data: [], meta: { page: 1, limit: 100, total: 0, totalPages: 0 } });
  });

  it('starts a session with only the two documented fields', async () => {
    const fetchMock = mockFetch(json({ data: { session: sessionBody(), reused: false, delivery: { agentOnline: true, delivered: true } } }, 201));
    const adapter = await import('../services/workzen-api.adapter');
    const result = await adapter.startLiveSession(TOKEN, { externalUserId: '7', externalEmployeeId: '42' });
    const call = callAt(fetchMock);
    expect(call[0]).toBe(`${BASE}/integration/v1/screen-live/sessions`);
    expect(sentBody(call)).toEqual({ externalUserId: '7', externalEmployeeId: '42' });
    expect(result.reused).toBe(false);
    expect(result.session.indicator).toEqual({ required: true, confirmed: false, confirmedAt: null });
  });

  it('rejects a session without an indicator block, so a missing indicator is never read as confirmed', async () => {
    mockFetch(json({ data: { session: { ...sessionBody(), indicator: undefined } } }));
    const adapter = await import('../services/workzen-api.adapter');
    await expect(adapter.startLiveSession(TOKEN, { externalUserId: '7', externalEmployeeId: '42' })).rejects.toMatchObject({ kind: 'INVALID_RESPONSE' });
  });

  it('reads one session, requests a ticket and stops a session on the documented paths', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const fetchMock = mockFetch(
      json({ data: sessionBody() }),
      json({ data: { ticket: 'tkt_secret', expiresAt: '2026-11-24T10:01:00.000Z', websocketPath: '/api/v1/ws/screen-live', viewerId: 'v-1' } }, 201),
      json({ data: { session: sessionBody({ status: 'ENDED' }), stopped: true } }),
    );
    const adapter = await import('../services/workzen-api.adapter');

    expect((await adapter.fetchLiveSession(TOKEN, id, '7')).status).toBe('ACTIVE');
    const ticket = await adapter.issueLiveTicket(TOKEN, id, '7');
    expect(ticket).toEqual({ ticket: 'tkt_secret', expiresAt: '2026-11-24T10:01:00.000Z', websocketPath: '/api/v1/ws/screen-live', viewerId: 'v-1' });
    expect((await adapter.stopLiveSession(TOKEN, id, '7')).stopped).toBe(true);

    const read = new URL(callAt(fetchMock, 0)[0]);
    expect(read.pathname).toBe(`/api/v1/integration/v1/screen-live/sessions/${id}`);
    expect(read.searchParams.get('externalUserId')).toBe('7');
    expect(callAt(fetchMock, 1)[0]).toBe(`${BASE}/integration/v1/screen-live/sessions/${id}/viewer-tickets`);
    expect(sentBody(callAt(fetchMock, 1))).toEqual({ externalUserId: '7' });
    expect(callAt(fetchMock, 2)[0]).toBe(`${BASE}/integration/v1/screen-live/sessions/${id}/stop`);
    expect(sentBody(callAt(fetchMock, 2))).toEqual({ externalUserId: '7' });
  });

  it('rejects a ticket response whose WebSocket path is not an absolute path', async () => {
    mockFetch(json({ data: { ticket: 't', expiresAt: 'x', websocketPath: 'wss://evil.example/ws', viewerId: 'v' } }, 201));
    const adapter = await import('../services/workzen-api.adapter');
    await expect(adapter.issueLiveTicket(TOKEN, 'id', '7')).rejects.toMatchObject({ kind: 'INVALID_RESPONSE' });
  });
});

describe('retry policy', () => {
  const unavailable = () => json({ error: { code: 'SERVICE_UNAVAILABLE' } }, 503);

  it('never retries calls that are not idempotent (link request, completion, start, ticket)', async () => {
    const adapter = await import('../services/workzen-api.adapter');
    for (const call of [
      () => adapter.createViewerLinkRequest(TOKEN, { externalUserId: '7', externalUserLabel: 'a', externalOrganizationLabel: 'b', codeChallenge: 'c' }),
      () => adapter.completeViewerLinkRequest(TOKEN, 'r', 'v'),
      () => adapter.startLiveSession(TOKEN, { externalUserId: '7', externalEmployeeId: '42' }),
      () => adapter.issueLiveTicket(TOKEN, 'id', '7'),
    ]) {
      const fetchMock = mockFetch(unavailable());
      await expect(call()).rejects.toMatchObject({ status: 503 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('retries a withdrawal, a stop and a lease renewal, which are safe to repeat', async () => {
    const adapter = await import('../services/workzen-api.adapter');

    const renewMock = mockFetch(unavailable(), json({ data: { leaseExpiresAt: '2026-11-24T10:00:45.000Z', leaseSeconds: 45 } }));
    expect((await adapter.renewViewerLink(TOKEN, '7')).leaseSeconds).toBe(45);
    expect(renewMock).toHaveBeenCalledTimes(2);

    let fetchMock = mockFetch(unavailable(), json({ data: { revoked: true } }));
    expect((await adapter.revokeViewerLink(TOKEN, '7')).revoked).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock = mockFetch(unavailable(), json({ data: { session: sessionBody({ status: 'ENDED' }), stopped: true } }));
    expect((await adapter.stopLiveSession(TOKEN, 'id', '7')).stopped).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('error mapping to safe frontend responses', () => {
  // [HTTP status, WorkZen code, Flowtrium code, Flowtrium status]
  const table: Array<[number, string, string, number]> = [
    [403, 'VIEWER_LINK_REQUIRED', 'LINK_REQUIRED', 409],
    [403, 'VIEWER_LINK_OWNER_REQUIRED', 'WORKZEN_OWNER_REQUIRED', 403],
    [403, 'VIEWER_LINK_LEASE_EXPIRED', 'LINK_LAPSED', 409],
    [409, 'VIEWER_LINK_NOT_APPROVED', 'LINK_PENDING_APPROVAL', 409],
    [410, 'VIEWER_LINK_REQUEST_USED', 'LINK_EXPIRED', 410],
    [410, 'VIEWER_LINK_REQUEST_EXPIRED', 'LINK_EXPIRED', 410],
    [400, 'INVALID_CODE_VERIFIER', 'LINK_FAILED', 409],
    [409, 'WORKZEN_USER_ALREADY_LINKED', 'WORKZEN_OWNER_ALREADY_LINKED', 409],
    [429, 'VIEWER_LINK_TOO_MANY_PENDING', 'RATE_LIMITED', 429],
    [403, 'SCREEN_LIVE_POLICY_DISABLED', 'MONITORING_POLICY_DISABLED', 403],
    [403, 'SCREEN_LIVE_ROLE_NOT_ALLOWED', 'POLICY_FORBIDS_VIEWING', 403],
    [403, 'EMPLOYEE_MONITORING_POLICY_DISABLED', 'EMPLOYEE_MONITORING_DISABLED', 403],
    [409, 'SCREENSHOT_POLICY_ACKNOWLEDGEMENT_REQUIRED', 'EMPLOYEE_ACKNOWLEDGEMENT_REQUIRED', 409],
    [404, 'EMPLOYEE_NOT_MAPPED', 'EMPLOYEE_NOT_AVAILABLE', 404],
    [409, 'SCREEN_LIVE_AGENT_OFFLINE', 'EMPLOYEE_APP_OFFLINE', 409],
    [409, 'SCREEN_LIVE_INDICATOR_UNSUPPORTED', 'EMPLOYEE_APP_OUTDATED', 409],
    [409, 'SCREEN_LIVE_TIME_SESSION_ENDED', 'EMPLOYEE_NOT_TRACKING', 409],
    [409, 'NO_ELIGIBLE_SCREEN_LIVE_SESSION', 'EMPLOYEE_NOT_TRACKING', 409],
    [409, 'SCREEN_LIVE_SESSION_IN_USE', 'SESSION_IN_USE', 409],
    [404, 'SCREEN_LIVE_SESSION_NOT_FOUND', 'SESSION_NOT_FOUND', 404],
    [403, 'SCREEN_LIVE_SESSION_FOREIGN', 'SESSION_NOT_FOUND', 404],
    [409, 'SCREEN_LIVE_SESSION_NOT_ACTIVE', 'SESSION_ENDED', 409],
    [409, 'SCREEN_LIVE_INDICATOR_NOT_CONFIRMED', 'INDICATOR_NOT_CONFIRMED', 409],
    [404, 'LIVE_SCREENS_DISABLED', 'WORKZEN_LIVE_DISABLED', 503],
    [403, 'INTEGRATION_SCOPE_DENIED', 'SCOPE_MISSING', 403],
  ];

  it.each(table)('HTTP %i %s becomes %s (%i)', async (httpStatus, workzenCode, liveCode, liveStatus) => {
    // A fresh response for every attempt: reads retry transient statuses (429), and a body can be read only once.
    // Retry-After: 0 exercises all retries with real timers, leaving Response.json's asynchronous body reads alone.
    global.fetch = jest.fn(async () => json(
      { error: { code: workzenCode, message: 'Priya Sharma priya@example.test is secret' }, requestId: 'rid-1' },
      httpStatus,
      { 'retry-after': '0' },
    )) as unknown as typeof fetch;
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');

    const caught = await fetchLiveEmployees(TOKEN, '7').catch((err: unknown) => err);
    const mapped = toLiveScreensError(caught);

    expect(mapped).not.toBeNull();
    expect(mapped?.code).toBe(liveCode);
    expect(mapped?.status).toBe(liveStatus);
    // WorkZen's own message text (which can hold names or emails) never reaches the frontend.
    expect(mapped?.message).not.toMatch(/Priya|priya@|secret/);
    const attempts = httpStatus === 429 ? 3 : 1;
    expect(global.fetch).toHaveBeenCalledTimes(attempts);
    // Every attempt's abort timer must be cleared, so it cannot leak into the next table case.
    const requestTimers = setTimeoutSpy.mock.calls.flatMap(([, delay], index) =>
      delay === 10_000 ? [setTimeoutSpy.mock.results[index].value] : [],
    );
    expect(requestTimers).toHaveLength(attempts);
    for (const timer of requestTimers) {
      expect(clearTimeoutSpy).toHaveBeenCalledWith(timer);
    }
  });

  it('maps connection-level failures by reason, and leaves unrelated errors alone', () => {
    expect(toLiveScreensError(new WorkzenFlowError('reauth_required'))?.code).toBe('WORKZEN_NOT_CONNECTED');
    expect(toLiveScreensError(new WorkzenFlowError('not_connected'))?.code).toBe('WORKZEN_NOT_CONNECTED');
    expect(toLiveScreensError(new WorkzenFlowError('insufficient_scope'))?.code).toBe('SCOPE_MISSING');
    expect(toLiveScreensError(new WorkzenFlowError('provider_unavailable'))).toMatchObject({ code: 'WORKZEN_UNAVAILABLE', status: 502 });
    expect(toLiveScreensError(new WorkzenFlowError('rate_limited', 'r', 4000))).toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 4000 });
    expect(toLiveScreensError(new WorkzenFlowError('provider_error', null, null, 'SOMETHING_NEW'))).toMatchObject({ code: 'WORKZEN_ERROR' });
    expect(toLiveScreensError(new Error('database exploded'))).toBeNull();
    const own = new LiveScreensError('SESSION_ENDED', 409, 'ended');
    expect(toLiveScreensError(own)).toBe(own);
  });
});
