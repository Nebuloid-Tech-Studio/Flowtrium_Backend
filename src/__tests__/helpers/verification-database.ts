import fs from 'fs';
import os from 'os';
import path from 'path';
import { QueryTypes, Sequelize } from 'sequelize';
import {
  VerificationConfig,
  VerificationRefusal,
  assertDisposableName,
  assertServerIdentityFacts,
  generateDisposableName,
  generateRunToken,
  ownershipComment,
  readVerificationConfig,
  SENTINEL_DATABASE,
  shouldKeepDatabase,
} from './verification-guard';

/**
 * Disposable-database lifecycle for the licensing verification harness. UNTESTED. Never run by default.
 *
 * Safety properties, in the order they are enforced:
 *  1. readVerificationConfig() must accept the environment (explicit mode, acknowledgement, loopback host,
 *     dedicated credentials; the application's own DB_* credentials are never used).
 *  2. The admin connection goes ONLY to the sentinel database, which a person created by hand. If it does not
 *     exist, the connection fails and the run is refused. The server must also be PostgreSQL 13+ and must not
 *     host a database named like an application database.
 *  3. The harness creates one database with a random, strictly patterned name, and tags it with a comment that
 *     holds a per-run token.
 *  4. Every destructive statement is preceded by a check that the connection is on that exact database.
 *  5. Cleanup drops only a database whose comment still equals this run's token.
 * None of this proves the server is disposable. A port forward to production passes every software check if
 * someone created the sentinel there. See guide/licensing-step16.md.
 */

export type EnvMap = Record<string, string | undefined>;

export interface DisposableDatabase {
  name: string;
  token: string;
  config: VerificationConfig;
  /** Connected to the sentinel database only. Used to create and drop the disposable database. */
  admin: Sequelize;
  /** Connected to the disposable database, with a single connection. Opened by openSqlConnection(). */
  sql: Sequelize | null;
  uploadDir: string;
  created: boolean;
}

export type MigrationFile =
  | 'add-organization-entitlements.sql'
  | 'add-organization-upgrade-requests.sql'
  | 'add-support-tickets.sql';

const MIGRATION_FILES: readonly string[] = [
  'add-organization-entitlements.sql',
  'add-organization-upgrade-requests.sql',
  'add-support-tickets.sql',
];

/** Environment variable groups removed from the process before application modules are imported. */
const SCRUBBED_PREFIXES = ['GOOGLE_', 'WORKZEN_', 'SMTP_', 'RESEND_'];
const SCRUBBED_NAMES = ['SUPERADMIN_EMAIL', 'SUPERADMIN_PASSWORD', 'ADMIN_EMAIL', 'PUBLIC_BASE_URL', 'FRONTEND_URL'];

function isScrubbed(key: string): boolean {
  return SCRUBBED_PREFIXES.some((prefix) => key.startsWith(prefix)) || SCRUBBED_NAMES.includes(key);
}

function newSequelize(config: VerificationConfig, database: string, maxConnections: number): Sequelize {
  return new Sequelize({
    dialect: 'postgres',
    host: config.host,
    port: config.port,
    database,
    username: config.user,
    password: config.password,
    logging: false,
    pool: { max: maxConnections, min: 0, idle: 1000, acquire: 30000 },
  });
}

async function currentDatabase(sequelize: Sequelize): Promise<string> {
  const rows = await sequelize.query<{ db: string }>('SELECT current_database() AS db', { type: QueryTypes.SELECT });
  return rows[0]?.db ?? '';
}

async function assertConnectedTo(sequelize: Sequelize, expected: string): Promise<void> {
  const actual = await currentDatabase(sequelize);
  if (actual !== expected) {
    throw new VerificationRefusal('WRONG_DATABASE', `Connected to an unexpected database (expected ${expected}).`);
  }
}

/** The PostgreSQL error code of a Sequelize error (for example 23503, 23505, 23514), if there is one. */
export function pgCode(err: unknown): string | undefined {
  const e = err as { original?: { code?: string }; parent?: { code?: string }; code?: string } | null | undefined;
  return e?.original?.code ?? e?.parent?.code ?? e?.code;
}

export function requireSql(ctx: DisposableDatabase): Sequelize {
  if (!ctx.sql) throw new VerificationRefusal('NO_SQL_CONNECTION', 'The disposable database connection is not open.');
  return ctx.sql;
}

/** The connection, after proving this run owns a disposable database and the connection is on it. */
async function ownedSql(ctx: DisposableDatabase): Promise<Sequelize> {
  assertDisposableName(ctx.name);
  if (!ctx.created) throw new VerificationRefusal('NOT_CREATED', 'This run did not create the database.');
  const sql = requireSql(ctx);
  await assertConnectedTo(sql, ctx.name);
  return sql;
}

/**
 * Applies the guard, connects to the sentinel database, creates one tagged disposable database, and returns its
 * handle. Any refusal leaves nothing created. If a step after creation fails, the database name is reported and
 * left in place for manual removal, because ownership could not be recorded.
 */
export async function createDisposableDatabase(env: EnvMap = process.env): Promise<DisposableDatabase> {
  const config = readVerificationConfig(env);
  const admin = newSequelize(config, SENTINEL_DATABASE, 1);

  try {
    await admin.authenticate();
  } catch (err) {
    await admin.close().catch(() => undefined);
    throw new VerificationRefusal(
      'SENTINEL_UNREACHABLE',
      `Could not connect to the sentinel database "${SENTINEL_DATABASE}". Create it by hand on the disposable server. (${err instanceof Error ? err.message : 'unknown error'})`,
    );
  }

  try {
    const identity = await admin.query<{ current_database: string; server_version_num: string }>(
      `SELECT current_database() AS current_database, current_setting('server_version_num') AS server_version_num`,
      { type: QueryTypes.SELECT },
    );
    const databases = await admin.query<{ datname: string }>('SELECT datname FROM pg_database', { type: QueryTypes.SELECT });
    assertServerIdentityFacts(
      {
        currentDatabase: identity[0]?.current_database ?? '',
        versionNum: Number(identity[0]?.server_version_num),
        presentDatabases: databases.map((row) => row.datname),
      },
      config,
    );
  } catch (err) {
    await admin.close().catch(() => undefined);
    throw err;
  }

  const name = generateDisposableName();
  const token = generateRunToken();
  assertDisposableName(name);
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowtrium-verify-'));
  const ctx: DisposableDatabase = { name, token, config, admin, sql: null, uploadDir, created: false };

  try {
    // The name matches a strict pattern, so interpolating it is safe. CREATE DATABASE cannot take parameters.
    await admin.query(`CREATE DATABASE "${name}"`, { type: QueryTypes.RAW });
    ctx.created = true;
    await admin.query(`COMMENT ON DATABASE "${name}" IS '${ownershipComment(token)}'`, { type: QueryTypes.RAW });
  } catch (err) {
    if (ctx.created) {
      console.error(
        `[verification] Database ${name} was created but could not be tagged, so it will NOT be dropped automatically. Remove it by hand after confirming it is yours.`,
      );
      ctx.created = false;
    }
    await admin.close().catch(() => undefined);
    throw err;
  }
  return ctx;
}

/** Opens the single-connection SQL handle on the disposable database. Used for migrations and assertions. */
export async function openSqlConnection(ctx: DisposableDatabase): Promise<Sequelize> {
  assertDisposableName(ctx.name);
  if (!ctx.created) throw new VerificationRefusal('NOT_CREATED', 'This run did not create the database.');
  const sql = newSequelize(ctx.config, ctx.name, 1);
  ctx.sql = sql;
  await assertConnectedTo(sql, ctx.name);
  return sql;
}

/**
 * Points the application's own configuration at the disposable database and removes everything that could reach an
 * external service. Call it BEFORE the first import of src/config/database, then jest.resetModules(). Returns a
 * function that restores the previous environment.
 */
export function bindApplicationEnvironment(ctx: DisposableDatabase): () => void {
  const saved = new Map<string, string | undefined>();
  const remember = (key: string) => {
    if (!saved.has(key)) saved.set(key, process.env[key]);
  };
  const set = (key: string, value: string) => {
    remember(key);
    process.env[key] = value;
  };

  for (const key of Object.keys(process.env)) {
    if (isScrubbed(key)) {
      remember(key);
      delete process.env[key];
    }
  }

  set('DB_HOST', ctx.config.host);
  set('DB_PORT', String(ctx.config.port));
  set('DB_NAME', ctx.name);
  set('DB_USER', ctx.config.user);
  set('DB_PASSWORD', ctx.config.password);
  set('NODE_ENV', 'test');
  set('UPLOAD_DIR', ctx.uploadDir);
  set('JWT_ACCESS_SECRET', 'verification-access-secret-not-a-real-secret');
  set('JWT_REFRESH_SECRET', 'verification-refresh-secret-not-a-real-secret');

  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

/** Throws if any external-service configuration is present. Call after the application modules are imported. */
export function assertExternalConfigurationAbsent(): void {
  const present = Object.keys(process.env).filter(isScrubbed);
  if (present.length > 0) {
    throw new VerificationRefusal(
      'EXTERNAL_CONFIG_PRESENT',
      `External-service configuration is present (${present.join(', ')}). Something loaded it after it was scrubbed.`,
    );
  }
}

/**
 * Replaces global fetch so any WorkZen, Resend or Google call made through fetch fails at once. This is a safety net,
 * not isolation: other transports (http, https, sockets) are not intercepted. Run the harness on a machine with
 * outbound traffic blocked where possible. Returns a function that restores fetch.
 */
export function blockOutboundNetwork(): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error('Outbound network access is blocked by the verification harness.');
  }) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/** Checks that the application's Sequelize instance really points at this run's disposable database. */
export async function assertApplicationTargetsDisposable(ctx: DisposableDatabase, app: Sequelize): Promise<void> {
  const cfg = app.config as unknown as { database?: string; host?: string; port?: string | number };
  if (cfg.database !== ctx.name || cfg.host !== ctx.config.host || Number(cfg.port) !== ctx.config.port) {
    throw new VerificationRefusal(
      'APP_NOT_BOUND',
      'The application database configuration does not point at the disposable database. Was src/config/database imported before the environment was bound?',
    );
  }
  await assertConnectedTo(app, ctx.name);
}

/**
 * Runs a migration file's text as one multi-statement query, the way `psql -f` would. A failure leaves the single
 * connection inside an aborted transaction, so it is rolled back before the error is rethrown.
 */
export async function applyMigration(ctx: DisposableDatabase, file: MigrationFile): Promise<void> {
  if (!MIGRATION_FILES.includes(file)) throw new VerificationRefusal('BAD_MIGRATION', 'Unknown migration file.');
  const sql = await ownedSql(ctx);
  // helpers -> __tests__ -> src -> project root
  const text = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'migrations', file), 'utf8');
  try {
    await sql.query(text, { type: QueryTypes.RAW });
  } catch (err) {
    await sql.query('ROLLBACK', { type: QueryTypes.RAW }).catch(() => undefined);
    throw err;
  }
}

/** Drops the new tables (child tables first) and the test trigger function. Disposable database only. */
export async function resetNewTables(ctx: DisposableDatabase): Promise<void> {
  const sql = await ownedSql(ctx);
  for (const statement of [
    'DROP TABLE IF EXISTS "support_ticket_messages"',
    'DROP TABLE IF EXISTS "support_tickets"',
    'DROP TABLE IF EXISTS "organization_upgrade_requests"',
    'DROP TABLE IF EXISTS "organization_entitlements"',
    'DROP TABLE IF EXISTS "organization_entitlement_markers"',
    'DROP FUNCTION IF EXISTS verification_block_entitlement_delete()',
  ]) {
    await sql.query(statement, { type: QueryTypes.RAW });
  }
}

/** Removes the synthetic organizations and users between tests. Disposable database only. */
export async function wipeSyntheticData(ctx: DisposableDatabase): Promise<void> {
  const sql = await ownedSql(ctx);
  await sql.query('DELETE FROM "users"', { type: QueryTypes.RAW });
  await sql.query('DELETE FROM "organization_settings"', { type: QueryTypes.RAW });
}

export interface DropResult {
  dropped: boolean;
  reason: string;
}

/**
 * Closes every connection this run opened, then drops the disposable database ONLY if this run created it and its
 * comment still holds this run's token. Otherwise it leaves the database alone and says why. Never throws, so it is
 * safe in afterAll. Set VERIFICATION_KEEP_DATABASE=1 to keep the database for inspection (connections still close).
 */
export async function dropDisposableDatabase(ctx: DisposableDatabase, app?: Sequelize): Promise<DropResult> {
  let result: DropResult = { dropped: false, reason: 'not attempted' };
  try {
    if (app) await app.close().catch(() => undefined);
    if (ctx.sql) await ctx.sql.close().catch(() => undefined);

    if (!ctx.created) {
      result = { dropped: false, reason: 'this run did not create a database' };
    } else if (!/^flowtrium_verify_[a-f0-9]{12}$/.test(ctx.name)) {
      result = { dropped: false, reason: 'the name is not a recognizable disposable name' };
    } else if (shouldKeepDatabase()) {
      result = { dropped: false, reason: 'VERIFICATION_KEEP_DATABASE=1' };
      console.error(`[verification] Keeping database ${ctx.name} for inspection (run token ${ctx.token}).`);
    } else {
      const rows = await ctx.admin.query<{ comment: string | null }>(
        `SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = :name`,
        { type: QueryTypes.SELECT, replacements: { name: ctx.name } },
      );
      if (rows.length === 1 && rows[0].comment === ownershipComment(ctx.token)) {
        await ctx.admin.query(`DROP DATABASE "${ctx.name}" WITH (FORCE)`, { type: QueryTypes.RAW });
        result = { dropped: true, reason: 'dropped' };
      } else {
        result = { dropped: false, reason: 'ownership comment does not match this run, so it was not dropped' };
        console.error(`[verification] Not dropping ${ctx.name}: ownership could not be established.`);
      }
    }
  } catch (err) {
    result = { dropped: false, reason: `cleanup failed: ${err instanceof Error ? err.message : 'unknown error'}` };
    console.error(`[verification] Cleanup of ${ctx.name} failed. Remove it by hand after checking its comment.`);
  } finally {
    await ctx.admin.close().catch(() => undefined);
    // Remove only a temporary directory this run made.
    const base = path.basename(ctx.uploadDir);
    if (base.startsWith('flowtrium-verify-') && path.dirname(ctx.uploadDir) === os.tmpdir()) {
      fs.rmSync(ctx.uploadDir, { recursive: true, force: true });
    }
  }
  return result;
}
