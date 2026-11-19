import crypto from 'crypto';

const ORIGINAL_ENV = process.env;

const WORKZEN_ENV = {
  WORKZEN_API_BASE_URL: 'https://api.workzen.example.test/',
  WORKZEN_AUTHORIZE_URL: 'https://auth.workzen.example.test/authorize',
  WORKZEN_TOKEN_URL: 'https://auth.workzen.example.test/token',
  WORKZEN_CLIENT_ID: 'flowtrium-test-client',
  WORKZEN_CLIENT_SECRET: 'test-client-secret-value',
  WORKZEN_CALLBACK_URL: 'https://flowtrium.example.test/api/organization/workzen/callback',
  WORKZEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
  WORKZEN_OAUTH_SCOPES: 'attendance.read',
};

beforeEach(() => {
  jest.resetModules();
  process.env = { ...ORIGINAL_ENV, ...WORKZEN_ENV };
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

describe('workzen config', () => {
  it('reports configured when every required variable is present', async () => {
    const { isWorkzenOAuthConfigured } = await import('../config/workzen.config');
    expect(isWorkzenOAuthConfigured()).toBe(true);
  });

  it('names missing variables without echoing any value', async () => {
    delete process.env.WORKZEN_CLIENT_SECRET;
    process.env.WORKZEN_CLIENT_ID = 'visible-client-id';
    const { getWorkzenOAuthConfig } = await import('../config/workzen.config');
    expect(() => getWorkzenOAuthConfig()).toThrow('WORKZEN_CLIENT_SECRET');
    try {
      getWorkzenOAuthConfig();
    } catch (err) {
      expect((err as Error).message).not.toContain('visible-client-id');
    }
  });

  it('rejects a non-https callback URL', async () => {
    process.env.WORKZEN_CALLBACK_URL = 'http://flowtrium.example.test/callback';
    const { getWorkzenOAuthConfig } = await import('../config/workzen.config');
    expect(() => getWorkzenOAuthConfig()).toThrow('WORKZEN_CALLBACK_URL must use https');
  });

  it('strips trailing slashes from the API base URL', async () => {
    const { getWorkzenOAuthConfig } = await import('../config/workzen.config');
    expect(getWorkzenOAuthConfig().apiBaseUrl).toBe('https://api.workzen.example.test');
  });
});

describe('workzen secrets', () => {
  it('round-trips a secret and never stores the plaintext', async () => {
    const { encryptWorkzenSecret, decryptWorkzenSecret } = await import('../utils/workzen-secrets');
    const payload = encryptWorkzenSecret('{"accessToken":"abc"}');
    expect(payload).not.toContain('abc');
    expect(decryptWorkzenSecret(payload)).toBe('{"accessToken":"abc"}');
  });

  it('rejects a tampered payload', async () => {
    const { encryptWorkzenSecret, decryptWorkzenSecret } = await import('../utils/workzen-secrets');
    const parts = encryptWorkzenSecret('secret').split(':');
    const tampered = Buffer.from(parts[3], 'base64');
    tampered[0] ^= 0xff;
    parts[3] = tampered.toString('base64');
    expect(() => decryptWorkzenSecret(parts.join(':'))).toThrow();
  });

  it('rejects a key that is not 32 bytes of hex', async () => {
    process.env.WORKZEN_ENCRYPTION_KEY = 'not-a-valid-key';
    const { encryptWorkzenSecret } = await import('../utils/workzen-secrets');
    expect(() => encryptWorkzenSecret('x')).toThrow('64 hex characters');
  });
});

describe('workzen OAuth helpers', () => {
  it('computes the RFC 7636 S256 challenge for the RFC example verifier', async () => {
    const { pkceChallengeFor } = await import('../utils/workzen-oauth');
    expect(pkceChallengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'))
      .toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('stores only a hash of the state, and the hash matches the state', async () => {
    const { createOAuthState, hashOAuthState } = await import('../utils/workzen-oauth');
    const { state, stateHash } = createOAuthState();
    expect(stateHash).toBe(hashOAuthState(state));
    expect(stateHash).not.toBe(state);
    expect(createOAuthState().state).not.toBe(state);
  });

  it('builds an authorisation URL with PKCE and no client secret', async () => {
    const { getWorkzenOAuthConfig } = await import('../config/workzen.config');
    const { buildAuthorizeUrl } = await import('../utils/workzen-oauth');
    const url = new URL(buildAuthorizeUrl(getWorkzenOAuthConfig(), 'state-value', 'challenge-value', 'flowtrium-org-uuid'));
    expect(url.searchParams.get('external_organization_id')).toBe('flowtrium-org-uuid');
    expect(url.origin + url.pathname).toBe('https://auth.workzen.example.test/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('flowtrium-test-client');
    expect(url.searchParams.get('state')).toBe('state-value');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-value');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.toString()).not.toContain(WORKZEN_ENV.WORKZEN_CLIENT_SECRET);
  });
});

// Webhook signature tests live in workzen-webhook.test.ts.
