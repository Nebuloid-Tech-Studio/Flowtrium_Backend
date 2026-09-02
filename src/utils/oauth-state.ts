import crypto from 'crypto';

const HMAC_ALGORITHM = 'sha256';
const STATE_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes
const SEPARATOR = '.';

interface StatePayload {
  userId: number;
  orgId: string;
  exp: number;
  nonce: string;
}

function getSecret(): Buffer {
  const raw = process.env.GOOGLE_STATE_SECRET;
  if (!raw) {
    throw new Error('GOOGLE_STATE_SECRET environment variable is not set');
  }
  return Buffer.from(raw, 'utf8');
}

function hmac(data: string, secret: Buffer): string {
  return crypto.createHmac(HMAC_ALGORITHM, secret).update(data, 'utf8').digest('base64url');
}

export function generateState(userId: number, orgId: string): string {
  const secret = getSecret();
  const payload: StatePayload = {
    userId,
    orgId,
    exp: Date.now() + STATE_EXPIRY_MS,
    nonce: crypto.randomBytes(16).toString('base64url'),
  };

  const data = JSON.stringify(payload);
  const dataB64 = Buffer.from(data, 'utf8').toString('base64url');
  const signature = hmac(dataB64, secret);

  return [dataB64, signature].join(SEPARATOR);
}

export interface VerifiedState {
  userId: number;
  orgId: string;
}

export function verifyState(state: string): VerifiedState {
  const secret = getSecret();
  const parts = state.split(SEPARATOR);
  if (parts.length !== 2) {
    throw new Error('Invalid state format');
  }

  const [dataB64, signature] = parts;
  const expectedSig = hmac(dataB64, secret);

  const sigBuf = Buffer.from(signature, 'base64url');
  const expectedBuf = Buffer.from(expectedSig, 'base64url');

  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new Error('Invalid state signature');
  }

  let payload: StatePayload;
  try {
    const data = Buffer.from(dataB64, 'base64url').toString('utf8');
    payload = JSON.parse(data) as StatePayload;
  } catch {
    throw new Error('Invalid state payload');
  }

  if (!payload.userId || !payload.orgId || !payload.exp || !payload.nonce) {
    throw new Error('Invalid state payload fields');
  }

  if (Date.now() > payload.exp) {
    throw new Error('OAuth state has expired');
  }

  return { userId: payload.userId, orgId: payload.orgId };
}
