import {
  ACK_ENV,
  ACK_PHRASE,
  ALLOW_PRESENT_ENV,
  DISPOSABLE_NAME_PATTERN,
  EnvMap,
  SENTINEL_DATABASE,
  ServerFacts,
  VerificationConfig,
  VerificationRefusal,
  VERIFICATION_MODE_ENV,
  assertDisposableName,
  assertServerIdentityFacts,
  generateDisposableName,
  isVerificationRequested,
  ownershipComment,
  readVerificationConfig,
} from './helpers/verification-guard';

// UNTESTED. Pure unit tests of the isolation guard's refusal logic. They use synthetic environment objects and
// import nothing that touches a database, the network, or a .env file, so they are safe to run by default.
// They prove only that the guard refuses the cases below. They do NOT prove a server is disposable.

const valid: EnvMap = {
  [VERIFICATION_MODE_ENV]: '1',
  [ACK_ENV]: ACK_PHRASE,
  VERIFICATION_PG_HOST: '127.0.0.1',
  VERIFICATION_PG_PORT: '5544',
  VERIFICATION_PG_USER: 'verification_role',
  VERIFICATION_PG_PASSWORD: 'synthetic-test-value',
};

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (err) {
    return err instanceof VerificationRefusal ? err.code : `OTHER:${String(err)}`;
  }
  return undefined;
}

function without(env: EnvMap, key: string): EnvMap {
  const copy: EnvMap = { ...env };
  delete copy[key];
  return copy;
}

describe('verification guard: configuration', () => {
  it('accepts a complete, explicit configuration', () => {
    const config: VerificationConfig = readVerificationConfig(valid);
    expect(config).toEqual({
      host: '127.0.0.1',
      port: 5544,
      user: 'verification_role',
      password: 'synthetic-test-value',
      allowedApplicationDatabases: [],
    });
  });

  it('is off unless the mode variable is exactly 1', () => {
    expect(isVerificationRequested({})).toBe(false);
    expect(isVerificationRequested({ [VERIFICATION_MODE_ENV]: 'true' })).toBe(false);
    expect(codeOf(() => readVerificationConfig(without(valid, VERIFICATION_MODE_ENV)))).toBe('MODE_OFF');
  });

  it('refuses NODE_ENV=production', () => {
    expect(codeOf(() => readVerificationConfig({ ...valid, NODE_ENV: 'production' }))).toBe('PRODUCTION_ENV');
  });

  it('refuses a missing or wrong acknowledgement', () => {
    expect(codeOf(() => readVerificationConfig(without(valid, ACK_ENV)))).toBe('NO_ACK');
    expect(codeOf(() => readVerificationConfig({ ...valid, [ACK_ENV]: 'yes' }))).toBe('NO_ACK');
  });

  it('refuses every missing variable, with no defaults', () => {
    for (const name of ['VERIFICATION_PG_HOST', 'VERIFICATION_PG_PORT', 'VERIFICATION_PG_USER', 'VERIFICATION_PG_PASSWORD']) {
      expect(codeOf(() => readVerificationConfig(without(valid, name)))).toBe('MISSING_VAR');
      expect(codeOf(() => readVerificationConfig({ ...valid, [name]: '   ' }))).toBe('MISSING_VAR');
    }
  });

  it('refuses non-loopback hosts', () => {
    for (const host of ['db.example.com', '10.0.0.5', '192.168.1.20', '0.0.0.0', 'localhost.example.com']) {
      expect(codeOf(() => readVerificationConfig({ ...valid, VERIFICATION_PG_HOST: host }))).toBe('HOST_NOT_LOOPBACK');
    }
  });

  it('accepts loopback hosts, which still prove nothing about what is behind them', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', 'LOCALHOST']) {
      expect(codeOf(() => readVerificationConfig({ ...valid, VERIFICATION_PG_HOST: host }))).toBeUndefined();
    }
  });

  it('refuses a bad port', () => {
    for (const port of ['0', '70000', 'abc', '54 32', '-1']) {
      expect(codeOf(() => readVerificationConfig({ ...valid, VERIFICATION_PG_PORT: port }))).toBe('BAD_PORT');
    }
  });

  it('refuses credentials that equal the application database credentials', () => {
    const env: EnvMap = { ...valid, DB_USER: 'verification_role', DB_PASSWORD: 'synthetic-test-value' };
    expect(codeOf(() => readVerificationConfig(env))).toBe('APP_CREDENTIALS_REUSED');
    // Different credentials are fine even when DB_* is set.
    expect(codeOf(() => readVerificationConfig({ ...valid, DB_USER: 'someone_else', DB_PASSWORD: 'other' }))).toBeUndefined();
  });

  it('accepts only known application database names in the allow list', () => {
    expect(readVerificationConfig({ ...valid, [ALLOW_PRESENT_ENV]: 'flowtrium' }).allowedApplicationDatabases).toEqual(['flowtrium']);
    expect(codeOf(() => readVerificationConfig({ ...valid, [ALLOW_PRESENT_ENV]: 'anything_else' }))).toBe('BAD_ALLOWLIST');
  });

  it('never puts the password in a refusal message', () => {
    try {
      readVerificationConfig({ ...valid, VERIFICATION_PG_HOST: 'db.example.com' });
    } catch (err) {
      expect(String((err as Error).message)).not.toContain('synthetic-test-value');
    }
  });
});

describe('verification guard: disposable names and ownership', () => {
  it('generates names that match the strict pattern', () => {
    for (let i = 0; i < 20; i++) {
      expect(DISPOSABLE_NAME_PATTERN.test(generateDisposableName())).toBe(true);
    }
  });

  it('accepts only the exact disposable pattern', () => {
    expect(() => assertDisposableName('flowtrium_verify_0123456789ab')).not.toThrow();
    for (const name of [
      'flowtrium',
      'postgres',
      'flowtrium_verification_sentinel',
      'flowtrium_verify_0123456789AB',
      'flowtrium_verify_0123456789a',
      'flowtrium_verify_0123456789abc',
      'flowtrium_verify_0123456789ab"; DROP DATABASE flowtrium; --',
      ' flowtrium_verify_0123456789ab',
    ]) {
      expect(codeOf(() => assertDisposableName(name))).toBe('BAD_DATABASE_NAME');
    }
  });

  it('builds an ownership comment only from a well-formed token', () => {
    expect(ownershipComment('0123456789abcdef0123456789abcdef')).toBe('flowtrium-verification-run:0123456789abcdef0123456789abcdef');
    expect(codeOf(() => ownershipComment("x'; DROP DATABASE flowtrium; --"))).toBe('BAD_TOKEN');
    expect(codeOf(() => ownershipComment('short'))).toBe('BAD_TOKEN');
  });
});

describe('verification guard: server identity facts', () => {
  const config: VerificationConfig = readVerificationConfig(valid);
  const good: ServerFacts = { currentDatabase: SENTINEL_DATABASE, versionNum: 160004, presentDatabases: [SENTINEL_DATABASE, 'postgres'] };

  it('accepts a sentinel-only server on PostgreSQL 13 or later', () => {
    expect(() => assertServerIdentityFacts(good, config)).not.toThrow();
    expect(() => assertServerIdentityFacts({ ...good, versionNum: 130000 }, config)).not.toThrow();
  });

  it('refuses when the admin connection is not on the sentinel database', () => {
    expect(codeOf(() => assertServerIdentityFacts({ ...good, currentDatabase: 'postgres' }, config))).toBe('NOT_SENTINEL');
  });

  it('refuses servers older than PostgreSQL 13', () => {
    expect(codeOf(() => assertServerIdentityFacts({ ...good, versionNum: 120012 }, config))).toBe('SERVER_TOO_OLD');
    expect(codeOf(() => assertServerIdentityFacts({ ...good, versionNum: Number.NaN }, config))).toBe('SERVER_TOO_OLD');
  });

  it('refuses a server that hosts an application-named database unless explicitly allowed', () => {
    const withApp: ServerFacts = { ...good, presentDatabases: [SENTINEL_DATABASE, 'flowtrium'] };
    expect(codeOf(() => assertServerIdentityFacts(withApp, config))).toBe('APPLICATION_DATABASE_PRESENT');
    const allowed = readVerificationConfig({ ...valid, [ALLOW_PRESENT_ENV]: 'flowtrium' });
    expect(() => assertServerIdentityFacts(withApp, allowed)).not.toThrow();
    // An allow-list entry for one name does not excuse another.
    const withProd: ServerFacts = { ...good, presentDatabases: [SENTINEL_DATABASE, 'flowtrium_production'] };
    expect(codeOf(() => assertServerIdentityFacts(withProd, allowed))).toBe('APPLICATION_DATABASE_PRESENT');
  });
});
