import crypto from 'crypto';

const ORIGINAL_ENV = process.env;

beforeEach(() => {
  jest.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.GOOGLE_STATE_SECRET = 'test-state-secret-for-unit-tests-32bytes!';
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

describe('oauth-state utils', () => {
  it('should generate and verify a valid state', async () => {
    const { generateState, verifyState } = await import('../utils/oauth-state');
    const state = generateState(42, 'org-uuid-123');
    const result = verifyState(state);

    expect(result.userId).toBe(42);
    expect(result.orgId).toBe('org-uuid-123');
  });

  it('should reject a modified state', async () => {
    const { generateState, verifyState } = await import('../utils/oauth-state');
    const state = generateState(1, 'org-1');

    const parts = state.split('.');
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload.userId = 999;
    const tamperedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const tamperedState = [tamperedPayload, parts[1]].join('.');

    expect(() => verifyState(tamperedState)).toThrow('Invalid state signature');
  });

  it('should reject a state with wrong signature', async () => {
    const { generateState, verifyState } = await import('../utils/oauth-state');
    const state = generateState(1, 'org-1');
    const parts = state.split('.');

    const fakeSig = crypto.randomBytes(32).toString('base64url');
    const badState = [parts[0], fakeSig].join('.');

    expect(() => verifyState(badState)).toThrow('Invalid state signature');
  });

  it('should reject an expired state', async () => {
    const { generateState, verifyState } = await import('../utils/oauth-state');

    const state = generateState(1, 'org-1');
    const parts = state.split('.');
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload.exp = Date.now() - 1000;
    const expiredPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');

    const secret = Buffer.from(process.env.GOOGLE_STATE_SECRET!, 'utf8');
    const sig = crypto.createHmac('sha256', secret).update(expiredPayload, 'utf8').digest('base64url');
    const expiredState = [expiredPayload, sig].join('.');

    expect(() => verifyState(expiredState)).toThrow('OAuth state has expired');
  });

  it('should reject malformed state (no separator)', async () => {
    const { verifyState } = await import('../utils/oauth-state');
    expect(() => verifyState('noseparator')).toThrow('Invalid state format');
  });

  it('should reject state with wrong number of parts', async () => {
    const { verifyState } = await import('../utils/oauth-state');
    expect(() => verifyState('a.b.c')).toThrow('Invalid state format');
  });

  it('should reject state with invalid base64url payload', async () => {
    const { verifyState } = await import('../utils/oauth-state');
    const secret = Buffer.from(process.env.GOOGLE_STATE_SECRET!, 'utf8');
    const badPayload = Buffer.from('not-valid-json').toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(badPayload, 'utf8').digest('base64url');
    expect(() => verifyState(`${badPayload}.${sig}`)).toThrow('Invalid state payload');
  });

  it('should reject state with missing fields', async () => {
    const { verifyState } = await import('../utils/oauth-state');
    const secret = Buffer.from(process.env.GOOGLE_STATE_SECRET!, 'utf8');
    const payload = JSON.stringify({ userId: 1 });
    const payloadB64 = Buffer.from(payload).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(payloadB64, 'utf8').digest('base64url');
    expect(() => verifyState(`${payloadB64}.${sig}`)).toThrow('Invalid state payload fields');
  });

  it('should throw when GOOGLE_STATE_SECRET is missing', async () => {
    delete process.env.GOOGLE_STATE_SECRET;
    const { generateState } = await import('../utils/oauth-state');
    expect(() => generateState(1, 'org-1')).toThrow('GOOGLE_STATE_SECRET environment variable is not set');
  });
});
