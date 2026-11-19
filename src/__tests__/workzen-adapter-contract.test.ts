const ORIGINAL_ENV = process.env;
const ORIGINAL_FETCH = global.fetch;
const SECRET = 'test-client-secret-value-0000';

beforeEach(() => {
  jest.resetModules();
  process.env = {
    ...ORIGINAL_ENV,
    WORKZEN_API_BASE_URL: 'https://api.workzen.example.test/api/v1',
    WORKZEN_AUTHORIZE_URL: 'https://api.workzen.example.test/api/v1/integrations/oauth/authorize',
    WORKZEN_TOKEN_URL: 'https://api.workzen.example.test/api/v1/integrations/oauth/token',
    WORKZEN_CLIENT_ID: 'wzc_test_client_id',
    WORKZEN_CLIENT_SECRET: SECRET,
    WORKZEN_CALLBACK_URL: 'https://flowtrium.example.test/api/organization/workzen/callback',
    WORKZEN_ENCRYPTION_KEY: 'a'.repeat(64),
  };
});

afterEach(() => {
  global.fetch = ORIGINAL_FETCH;
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

const ORG = '5b1f3a2e-7c9d-4e21-9a10-3f2b6c8d1e44';
const tokenBody = {
  access_token: 'wziat_access',
  token_type: 'Bearer',
  expires_in: 900,
  refresh_token: 'wzirt_refresh',
  refresh_expires_in: 2592000,
  scope: 'attendance:read employees:read',
  connection: { id: 'conn-1', organization_id: 'wz-org-1', external_organization_id: ORG, status: 'ACTIVE' },
};

describe('token exchange (verified contract)', () => {
  it('sends external_organization_id, PKCE verifier and client secret, and returns the connection', async () => {
    const fetchMock = jest.fn().mockResolvedValue(json(tokenBody));
    global.fetch = fetchMock as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');

    const tokens = await adapter.exchangeAuthorizationCode('code-abc-123', 'verifier-xyz', ORG);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = new URLSearchParams(init.body as string);
    expect(sent.get('grant_type')).toBe('authorization_code');
    expect(sent.get('external_organization_id')).toBe(ORG);
    expect(sent.get('code_verifier')).toBe('verifier-xyz');
    expect(sent.get('client_secret')).toBe(SECRET);
    expect(tokens.connection).toEqual({ id: 'conn-1', organizationId: 'wz-org-1', externalOrganizationId: ORG, status: 'ACTIVE' });
  });

  it('reports a response without connection information as null, so the caller can refuse it', async () => {
    global.fetch = jest.fn().mockResolvedValue(json({ ...tokenBody, connection: undefined })) as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    const tokens = await adapter.exchangeAuthorizationCode('code-abc-123', 'v', ORG);
    expect(tokens.connection).toBeNull();
  });
});

describe('WorkZen error classification ({ error: { code, message }, requestId })', () => {
  it.each([
    [400, 'INVALID_GRANT', 'INVALID_GRANT'],
    [401, 'REFRESH_TOKEN_REUSED', 'REFRESH_TOKEN_REUSED'],
    [401, 'INVALID_CLIENT', 'INVALID_CLIENT'],
    [401, 'INTEGRATION_TOKEN_EXPIRED', 'ACCESS_TOKEN_EXPIRED'],
    [401, 'INTEGRATION_TOKEN_INVALID', 'ACCESS_TOKEN_REJECTED'],
    [403, 'INTEGRATION_SCOPE_DENIED', 'INSUFFICIENT_SCOPE'],
    [404, 'EMPLOYEE_NOT_MAPPED', 'EMPLOYEE_NOT_MAPPED'],
    [401, 'INTEGRATION_REVOKED', 'CONNECTION_REVOKED'],
    [403, 'INTEGRATION_CONNECTION_INACTIVE', 'CONNECTION_REVOKED'],
    [403, 'ORGANIZATION_SUSPENDED', 'HTTP_ERROR'],
    [400, 'INVALID_REQUEST', 'INVALID_REQUEST'],
  ])('HTTP %i %s becomes %s', async (status, code, kind) => {
    const adapter = await import('../services/workzen-api.adapter');
    const err = adapter.classifyWorkzenError(status, { error: { code, message: 'secret text' }, requestId: 'req-1' }, null);
    expect(err.kind).toBe(kind);
    expect(err.requestId).toBe('req-1');
    expect(err.workzenCode).toBe(code);
    expect(err.message).not.toContain('secret text');
  });

  it('treats an unknown 401 as rejected, not as a transient failure', async () => {
    const adapter = await import('../services/workzen-api.adapter');
    expect(adapter.classifyWorkzenError(401, null, null).kind).toBe('ACCESS_TOKEN_REJECTED');
  });

  it('reads a flat OAuth error string as unknown, so it is never mistaken for a WorkZen code', async () => {
    const adapter = await import('../services/workzen-api.adapter');
    const err = adapter.classifyWorkzenError(400, { error: 'invalid_grant' }, null);
    expect(err.kind).toBe('INVALID_REQUEST');
  });

  it('keeps retry-after on rate limits', async () => {
    global.fetch = jest.fn().mockResolvedValue(json({ error: { code: 'RATE_LIMITED', message: 'slow' }, requestId: 'r' }, 429, { 'retry-after': '0' })) as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    await expect(adapter.refreshAccessToken('wzirt_x')).rejects.toMatchObject({ kind: 'RATE_LIMITED', status: 429 });
  });
});

describe('refresh and retry rules', () => {
  it('does not retry a refresh, because refresh tokens rotate', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response('busy', { status: 503 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    await expect(adapter.refreshAccessToken('wzirt_x')).rejects.toMatchObject({ kind: 'HTTP_ERROR', status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a read after a transient 503', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(json({ data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0 } }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    await expect(adapter.fetchEmployees('wziat_x', { page: 1, limit: 20 })).resolves.toMatchObject({ meta: { total: 0 } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a 401 read', async () => {
    const fetchMock = jest.fn().mockResolvedValue(json({ error: { code: 'INTEGRATION_TOKEN_EXPIRED', message: 'x' }, requestId: 'r' }, 401));
    global.fetch = fetchMock as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    await expect(adapter.fetchAttendanceStatus('wziat_x', 'emp-1')).rejects.toMatchObject({ kind: 'ACCESS_TOKEN_EXPIRED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps a timeout to TIMEOUT', async () => {
    global.fetch = jest.fn().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' })) as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    await expect(adapter.refreshAccessToken('wzirt_x')).rejects.toMatchObject({ kind: 'TIMEOUT' });
  });
});

describe('revocation and webhook subscription calls', () => {
  it('posts token, hint and client credentials to the verified revoke path', async () => {
    const fetchMock = jest.fn().mockResolvedValue(json({}, 200));
    global.fetch = fetchMock as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    await adapter.revokeRemote('wzirt_refresh', 'refresh_token');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.workzen.example.test/api/v1/integrations/oauth/revoke');
    const sent = new URLSearchParams(init.body as string);
    expect(sent.get('token')).toBe('wzirt_refresh');
    expect(sent.get('token_type_hint')).toBe('refresh_token');
    expect(sent.get('client_secret')).toBe(SECRET);
  });

  it('surfaces a failed revocation so the caller keeps the credentials', async () => {
    global.fetch = jest.fn().mockResolvedValue(json({ error: { code: 'INVALID_CLIENT', message: 'x' }, requestId: 'r-9' }, 401)) as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    await expect(adapter.revokeRemote('wzirt_refresh', 'refresh_token')).rejects.toMatchObject({ kind: 'INVALID_CLIENT', requestId: 'r-9' });
  });

  it('submits employee suggestions with emailVerified false and is not retried', async () => {
    const fetchMock = jest.fn().mockResolvedValue(json({ data: [{ externalEmployeeId: '7', status: 'PENDING' }] }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    const result = await adapter.matchEmployees('wziat_x', [{ externalEmployeeId: '7', email: 'a@example.test', emailVerified: false }]);
    expect(result.data[0].status).toBe('PENDING');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.workzen.example.test/api/v1/integration/v1/employees/match');
    expect(JSON.parse(init.body as string).employees[0].emailVerified).toBe(false);
  });

  it('creates a subscription and returns the secret WorkZen issues once', async () => {
    const fetchMock = jest.fn().mockResolvedValue(json({ data: { subscription: { id: 'sub-1', status: 'ACTIVE' }, secret: 'wz_whsec_test' } }, 201));
    global.fetch = fetchMock as unknown as typeof fetch;
    const adapter = await import('../services/workzen-api.adapter');
    const created = await adapter.createWebhookSubscription('wziat_x', { url: 'https://hooks.example.test/x', eventTypes: ['attendance.started'] });
    expect(created.data.subscription.id).toBe('sub-1');
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe('https://api.workzen.example.test/api/v1/integration/v1/webhooks');
  });
});
