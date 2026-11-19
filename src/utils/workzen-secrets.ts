import crypto from 'crypto';

/**
 * AES-256-GCM for WorkZen credentials and PKCE verifiers. Uses WORKZEN_ENCRYPTION_KEY, which is
 * separate from the Google key so the two integrations can be rotated independently.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;
const FORMAT_VERSION = 'wz1';

function getKey(): Buffer {
  const raw = process.env.WORKZEN_ENCRYPTION_KEY ?? '';
  if (!raw) {
    throw new Error('WORKZEN_ENCRYPTION_KEY is not set');
  }
  const key = Buffer.from(raw, 'hex');
  if (key.length !== KEY_LENGTH || !/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error('WORKZEN_ENCRYPTION_KEY must be 64 hex characters (32 bytes)');
  }
  return key;
}

export function encryptWorkzenSecret(plaintext: string): string {
  const key = getKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [
    FORMAT_VERSION,
    iv.toString('base64'),
    authTag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

export function decryptWorkzenSecret(payload: string): string {
  const key = getKey();
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new Error('Invalid WorkZen secret payload');
  }
  const [, ivB64, authTagB64, encryptedB64] = parts;
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'), {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(Buffer.from(authTagB64, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedB64, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
