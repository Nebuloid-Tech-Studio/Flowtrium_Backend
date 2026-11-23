import crypto from 'crypto';

/**
 * Isolation guard for the licensing database verification harness. UNTESTED.
 *
 * Everything here is pure (no database, no network, no .env). It decides whether a verification run may start,
 * and it FAILS CLOSED: any missing or doubtful condition throws a VerificationRefusal.
 *
 * What software can and cannot establish:
 * - It CAN refuse non-loopback hosts, reused application credentials, production-looking environments, unnamed
 *   databases, and servers that lack the sentinel database or that hold a known application database.
 * - It CANNOT prove that 127.0.0.1:<port> is a disposable server. An SSH tunnel or port forward makes a remote
 *   production server look local. The explicit acknowledgement, the sentinel database, and the dedicated
 *   credentials are evidence a person set the server up for verification, not proof. A person must confirm
 *   the server by hand (see guide/licensing-step16.md) before setting the acknowledgement.
 */

export const VERIFICATION_MODE_ENV = 'FLOWTRIUM_DB_VERIFICATION';
export const ACK_ENV = 'FLOWTRIUM_VERIFICATION_ACK';
export const ACK_PHRASE = 'I-CONFIRMED-THIS-POSTGRES-SERVER-IS-DISPOSABLE-AND-NOT-A-TUNNEL-TO-PRODUCTION';
export const KEEP_DATABASE_ENV = 'VERIFICATION_KEEP_DATABASE';
export const ALLOW_PRESENT_ENV = 'VERIFICATION_ALLOW_PRESENT_DATABASES';

/** A database a person creates by hand on the disposable server. Production servers will not have it. */
export const SENTINEL_DATABASE = 'flowtrium_verification_sentinel';
export const DISPOSABLE_PREFIX = 'flowtrium_verify_';
export const DISPOSABLE_NAME_PATTERN = /^flowtrium_verify_[a-f0-9]{12}$/;
export const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '::1'];
/** Names an application or production database is likely to have. A disposable server must not host them. */
export const KNOWN_APPLICATION_DATABASES = ['flowtrium', 'flowtrium_prod', 'flowtrium_production'];
/** PostgreSQL 13: gen_random_uuid() and DROP DATABASE ... WITH (FORCE). */
export const MIN_SERVER_VERSION_NUM = 130000;

export class VerificationRefusal extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'VerificationRefusal';
  }
}

export type EnvMap = Record<string, string | undefined>;

export interface VerificationConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  /** Known application database names that a person explicitly allowed to exist on this server. */
  allowedApplicationDatabases: string[];
}

export function isVerificationRequested(env: EnvMap = process.env): boolean {
  return env[VERIFICATION_MODE_ENV] === '1';
}

export function shouldKeepDatabase(env: EnvMap = process.env): boolean {
  return env[KEEP_DATABASE_ENV] === '1';
}

function need(env: EnvMap, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new VerificationRefusal('MISSING_VAR', `${name} must be set explicitly. No defaults are used.`);
  }
  return value;
}

/**
 * Validates the environment for a verification run. Reads only the VERIFICATION_* variables and compares them with
 * the application's DB_* values so those are never reused. Messages never contain a password.
 */
export function readVerificationConfig(env: EnvMap = process.env): VerificationConfig {
  if (!isVerificationRequested(env)) {
    throw new VerificationRefusal('MODE_OFF', `${VERIFICATION_MODE_ENV}=1 is required to run the verification harness.`);
  }
  if (env.NODE_ENV === 'production') {
    throw new VerificationRefusal('PRODUCTION_ENV', 'Refusing to run with NODE_ENV=production.');
  }
  if (env[ACK_ENV] !== ACK_PHRASE) {
    throw new VerificationRefusal(
      'NO_ACK',
      `${ACK_ENV} must equal the acknowledgement phrase. Set it only after confirming by hand that the server is disposable.`,
    );
  }

  const host = need(env, 'VERIFICATION_PG_HOST');
  if (!LOOPBACK_HOSTS.includes(host.toLowerCase())) {
    throw new VerificationRefusal('HOST_NOT_LOOPBACK', 'VERIFICATION_PG_HOST must be a loopback address.');
  }

  const portText = need(env, 'VERIFICATION_PG_PORT');
  const port = Number(portText);
  if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535) {
    throw new VerificationRefusal('BAD_PORT', 'VERIFICATION_PG_PORT must be a port number.');
  }

  const user = need(env, 'VERIFICATION_PG_USER');
  const password = need(env, 'VERIFICATION_PG_PASSWORD');

  // The application's own database credentials must never be reused for verification.
  if (env.DB_USER !== undefined && env.DB_PASSWORD !== undefined && user === env.DB_USER && password === env.DB_PASSWORD) {
    throw new VerificationRefusal(
      'APP_CREDENTIALS_REUSED',
      'The verification credentials equal the application DB_USER and DB_PASSWORD. Create a dedicated role.',
    );
  }

  const allowed = (env[ALLOW_PRESENT_ENV] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  for (const name of allowed) {
    if (!KNOWN_APPLICATION_DATABASES.includes(name)) {
      throw new VerificationRefusal('BAD_ALLOWLIST', `${ALLOW_PRESENT_ENV} may only name: ${KNOWN_APPLICATION_DATABASES.join(', ')}.`);
    }
  }

  return { host, port, user, password, allowedApplicationDatabases: allowed };
}

/** What the harness learns about the server after connecting to the sentinel database. */
export interface ServerFacts {
  currentDatabase: string;
  versionNum: number;
  presentDatabases: string[];
}

export function assertServerIdentityFacts(facts: ServerFacts, config: VerificationConfig): void {
  if (facts.currentDatabase !== SENTINEL_DATABASE) {
    throw new VerificationRefusal('NOT_SENTINEL', 'The admin connection is not on the sentinel database.');
  }
  if (!(facts.versionNum >= MIN_SERVER_VERSION_NUM)) {
    throw new VerificationRefusal('SERVER_TOO_OLD', 'PostgreSQL 13 or later is required.');
  }
  const forbidden = facts.presentDatabases.filter(
    (name) => KNOWN_APPLICATION_DATABASES.includes(name) && !config.allowedApplicationDatabases.includes(name),
  );
  if (forbidden.length > 0) {
    throw new VerificationRefusal(
      'APPLICATION_DATABASE_PRESENT',
      `This server hosts a database named like an application database (${forbidden.join(', ')}). It may be a development or production server.`,
    );
  }
}

export function generateDisposableName(random: Buffer = crypto.randomBytes(6)): string {
  const name = `${DISPOSABLE_PREFIX}${random.toString('hex')}`;
  assertDisposableName(name);
  return name;
}

/** The only database names the harness will ever create, comment on, or drop. Also keeps SQL interpolation safe. */
export function assertDisposableName(name: string): void {
  if (!DISPOSABLE_NAME_PATTERN.test(name)) {
    throw new VerificationRefusal('BAD_DATABASE_NAME', 'Not a recognizable disposable verification database name.');
  }
}

export function generateRunToken(): string {
  return crypto.randomBytes(16).toString('hex');
}

/** Stored as the database comment when the harness creates it. Cleanup drops only a database whose comment matches. */
export function ownershipComment(token: string): string {
  if (!/^[a-f0-9]{32}$/.test(token)) {
    throw new VerificationRefusal('BAD_TOKEN', 'The run token is malformed.');
  }
  return `flowtrium-verification-run:${token}`;
}
