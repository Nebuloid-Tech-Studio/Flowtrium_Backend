import crypto from 'crypto';

const ORIGINAL_ENV = process.env;

beforeEach(() => {
  jest.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.GOOGLE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

describe('crypto utils', () => {
  it('should encrypt and decrypt a string round trip', async () => {
    const { encrypt, decrypt } = await import('../utils/crypto');
    const plaintext = 'ya29.a0AfH6SMBx_test-access-token_12345';

    const encrypted = encrypt(plaintext);
    const decrypted = decrypt(encrypted);

    expect(decrypted).toBe(plaintext);
  });

  it('should produce different ciphertext for the same plaintext (random IV)', async () => {
    const { encrypt } = await import('../utils/crypto');
    const plaintext = 'same-token';

    const enc1 = encrypt(plaintext);
    const enc2 = encrypt(plaintext);

    expect(enc1).not.toBe(enc2);
  });

  it('should fail to decrypt tampered ciphertext', async () => {
    const { encrypt, decrypt } = await import('../utils/crypto');
    const encrypted = encrypt('secret');

    const parts = encrypted.split(':');
    const tampered = [parts[0], parts[1], parts[2], Buffer.from('tampered-data').toString('base64')].join(':');

    expect(() => decrypt(tampered)).toThrow();
  });

  it('should fail to decrypt with a wrong key', async () => {
    const { encrypt } = await import('../utils/crypto');
    const encrypted = encrypt('secret');

    process.env.GOOGLE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    const { decrypt: decryptWithWrongKey } = await import('../utils/crypto');

    expect(() => decryptWithWrongKey(encrypted)).toThrow();
  });

  it('should reject payload with wrong number of parts', async () => {
    const { decrypt } = await import('../utils/crypto');
    expect(() => decrypt('invalid')).toThrow('Invalid encrypted payload format');
  });

  it('should reject payload with wrong version', async () => {
    const { decrypt } = await import('../utils/crypto');
    expect(() => decrypt('2:abc:def:ghi')).toThrow('Unsupported encryption format version');
  });

  it('should throw when GOOGLE_ENCRYPTION_KEY is missing', async () => {
    delete process.env.GOOGLE_ENCRYPTION_KEY;
    const { encrypt } = await import('../utils/crypto');
    expect(() => encrypt('test')).toThrow('GOOGLE_ENCRYPTION_KEY environment variable is not set');
  });

  it('should throw when GOOGLE_ENCRYPTION_KEY is wrong length', async () => {
    process.env.GOOGLE_ENCRYPTION_KEY = 'not-a-hex-key';
    const { encrypt } = await import('../utils/crypto');
    expect(() => encrypt('test')).toThrow('GOOGLE_ENCRYPTION_KEY must be a 64-character hex string');
  });
});
