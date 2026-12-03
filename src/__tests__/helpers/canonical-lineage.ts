import { spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import path from 'path';
import type { Sequelize } from 'sequelize';

// Runs the real migration files with the real psql client, the way an administrator would, against a LOCAL server only.

export const MIGRATION_DIR = path.resolve(__dirname, '../../../migrations/canonical-lineage');

export interface PsqlResult {
  ok: boolean;
  out: string;
  err: string;
}

export interface Login {
  user: string;
  password: string;
}

const host = process.env.DB_HOST || 'localhost';

/** The test server's superuser. Read once: some tests later point DB_USER at the application's ordinary role. */
export const ADMIN: Login = { user: process.env.DB_USER || 'postgres', password: process.env.DB_PASSWORD || 'postgres' };

function invocation(database: string, args: string[], login: Login) {
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('These tests require a local PostgreSQL server');
  return {
    args: ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-d', database, ...args],
    env: {
      ...process.env,
      PGHOST: host,
      PGPORT: process.env.DB_PORT || '5432',
      PGUSER: login.user,
      PGPASSWORD: login.password,
    },
  };
}

export function psql(database: string, args: string[], login: Login = ADMIN): PsqlResult {
  const call = invocation(database, args, login);
  const run = spawnSync('psql', call.args, { env: call.env, encoding: 'utf8' });
  if (run.error) throw run.error;
  return { ok: run.status === 0, out: run.stdout.trim(), err: run.stderr.trim() };
}

/** The same, without blocking, for tests with two sessions at once. */
export function psqlAsync(database: string, args: string[], login: Login = ADMIN): Promise<PsqlResult> {
  const call = invocation(database, args, login);
  return new Promise((resolve, reject) => {
    const child = spawn('psql', call.args, { env: call.env });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ ok: code === 0, out: out.trim(), err: err.trim() }));
  });
}

/** Runs SQL that must succeed and returns its output. */
export function sql(database: string, text: string, login: Login = ADMIN): string {
  const run = psql(database, ['-c', text], login);
  if (!run.ok) throw new Error(`SQL failed: ${run.err}\n${text.slice(0, 400)}`);
  return run.out;
}

export const runFile = (database: string, file: string, vars: string[] = [], login: Login = ADMIN): PsqlResult =>
  psql(database, [...vars.flatMap((v) => ['-v', v]), '-f', path.join(MIGRATION_DIR, file)], login);

/** Runs a migration file that must succeed. */
export function mustRun(database: string, file: string, vars: string[] = [], login: Login = ADMIN): void {
  const run = runFile(database, file, vars, login);
  if (!run.ok) throw new Error(`${file} failed: ${run.err}`);
}

/** The whole schema as pg_dump prints it, including privileges, without owners. */
export function schemaDump(database: string): string {
  const call = invocation(database, [], ADMIN);
  const dump = spawnSync('pg_dump', ['--schema-only', '--no-owner', '-d', database], { env: call.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (dump.status !== 0) throw new Error(dump.stderr);
  return dump.stdout.split('\n').filter((line) => !/^\\(un)?restrict /.test(line)).join('\n');
}

/** The restricted application role exactly as the cutover creates it (migrations/database-role), with a password for the tests. */
export function createApplicationRole(database: string, login: Login): void {
  mustRun(database, '../database-role/02-create-role.sql', [`app_role=${login.user}`]);
  sql(database, `ALTER ROLE ${login.user} PASSWORD '${login.password}'`);
  grantApplicationRole(database, login);
}

export const grantApplicationRole = (database: string, login: Login): void =>
  mustRun(database, '../database-role/03-grants.sql', [`app_role=${login.user}`]);

export interface RestrictedConnection {
  /** The application's own connection object, freshly loaded and logged in as the restricted role. */
  db: Sequelize;
  role: string;
  /** Every statement PostgreSQL refused for lack of a right, also when the application caught the error. */
  denied: string[];
  /** Every successful write as `table:INSERT`, `table:UPDATE` or `table:DELETE`. */
  writes: Set<string>;
}

/**
 * Replaces an administrator's connection by the restricted role with the reviewed grants. Everything the test imports afterwards uses
 * it. The caller restores process.env and, after dropping the database, the role.
 */
export async function connectRestricted(database: string, current: { close(): Promise<void> }): Promise<RestrictedConnection> {
  const login: Login = { user: `restricted_ci_${crypto.randomBytes(6).toString('hex')}`, password: crypto.randomBytes(12).toString('hex') };
  createApplicationRole(database, login);
  await current.close();
  jest.resetModules();
  Object.assign(process.env, { DB_USER: login.user, DB_PASSWORD: login.password });
  const db = (await import('../../config/database')).default as unknown as Sequelize;
  const denied: string[] = [];
  const writes = new Set<string>();

  const run = db.query.bind(db) as unknown as (...args: unknown[]) => Promise<unknown>;
  (db as unknown as { query: unknown }).query = async (...args: unknown[]) => {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { query?: string } | undefined)?.query ?? '');
    try {
      const result = await run(...args);
      for (const [, table] of text.matchAll(/\bINSERT INTO "(\w+)"/g)) {
        writes.add(`${table}:INSERT`);
        if (/\bDO UPDATE SET\b/.test(text)) writes.add(`${table}:UPDATE`);
      }
      for (const [, table] of text.matchAll(/\bUPDATE "(\w+)" SET\b/g)) writes.add(`${table}:UPDATE`);
      for (const [, table] of text.matchAll(/\bDELETE FROM "(\w+)"/g)) writes.add(`${table}:DELETE`);
      return result;
    } catch (error) {
      const failure = error as { message?: string; original?: { code?: string } };
      if (failure.original?.code === '42501') denied.push(`${failure.message} <- ${text.slice(0, 200)}`);
      throw error;
    }
  };

  const [who] = (await db.query(`SELECT current_user::text AS "role", current_setting('is_superuser') AS "superuser"`))[0] as Array<{
    role: string;
    superuser: string;
  }>;
  if (who.role !== login.user || who.superuser !== 'off') throw new Error(`expected the restricted role, connected as ${who.role}`);
  return { db, role: login.user, denied, writes };
}

/** Roles, the whole structural migration and the operator grants. */
export function applyStructure(database: string): void {
  for (const file of ['00-roles.sql', '01-structure.sql', '04-operator-grants.sql']) mustRun(database, file);
}
