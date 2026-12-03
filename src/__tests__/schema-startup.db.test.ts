import crypto from 'crypto';
import { ChildProcess, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { configuredSchemaMode } from '../config/schema-startup';
import {
  ADMIN,
  Login,
  applyStructure,
  createApplicationRole,
  psql,
  psqlAsync,
  runFile,
  schemaDump,
  sql,
} from './helpers/canonical-lineage';

// Opt-in: needs CANONICAL_LINEAGE_DB_TESTS=1, `npm run build`, a LOCAL PostgreSQL server (superuser) and psql and pg_dump.
// The backend under test is the built dist/app.js in its own process, started the way production starts it.
const live = process.env.CANONICAL_LINEAGE_DB_TESTS === '1' ? describe : describe.skip;

jest.setTimeout(180_000);

const ROOT = path.resolve(__dirname, '../..');
const run = crypto.randomBytes(4).toString('hex');
const APP: Login = { user: `startup_ci_app_${run}`, password: crypto.randomBytes(12).toString('hex') };
const BASE = `startup_${run}_base`;
const GRANTED = `startup_${run}_granted`;
const MIGRATED = `startup_${run}_migrated`;
const SUPERADMIN = 'superadmin@startup.test';
const BROKEN = /permission denied|must be owner|42501|job failed|maintenance failed/i;

const roleFile = (db: string, file: string, role = APP.user) => runFile(db, `../database-role/${file}`, [`app_role=${role}`]);
const failedWith = (message: string) => ({ ok: false, err: expect.stringContaining(message) });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('what decides between synchronising and validating', () => {
  it.each<[NodeJS.ProcessEnv, string]>([
    [{}, 'sync'],
    [{ NODE_ENV: 'development' }, 'sync'],
    [{ NODE_ENV: 'test' }, 'sync'],
    [{ NODE_ENV: 'production' }, 'validate'],
    [{ NODE_ENV: 'production', DB_SCHEMA_MODE: 'sync' }, 'sync'],
    [{ DB_SCHEMA_MODE: ' Validate ' }, 'validate'],
  ])('%j means %s', (env, mode) => {
    expect(configuredSchemaMode(env)).toBe(mode);
  });

  it('does not guess when the setting is misspelled', () => {
    expect(() => configuredSchemaMode({ DB_SCHEMA_MODE: 'validated' })).toThrow('DB_SCHEMA_MODE must be');
  });
});

live('backend startup and the restricted application role (PostgreSQL)', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'flowtrium-startup-'));
  const created: string[] = [];
  const running = new Set<ChildProcess>();
  const VALIDATE = { DB_SCHEMA_MODE: 'validate' };

  const copyOf = (template: string): string => {
    const name = `startup_${run}_${created.length}`;
    sql('postgres', `CREATE DATABASE "${name}" TEMPLATE "${template}"`);
    created.push(name);
    return name;
  };

  const backendEnv = (db: string, login: Login, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH,
    DB_HOST: process.env.DB_HOST || 'localhost',
    DB_PORT: process.env.DB_PORT || '5432',
    DB_NAME: db,
    DB_USER: login.user,
    DB_PASSWORD: login.password,
    JWT_ACCESS_SECRET: 'startup-access-secret',
    JWT_REFRESH_SECRET: 'startup-refresh-secret',
    SUPERADMIN_EMAIL: SUPERADMIN,
    SUPERADMIN_PASSWORD: 'startup-only-not-a-secret',
    UPLOAD_DIR: work,
    ...extra,
  });

  async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as net.AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
  }

  /** Starts the real backend and waits until it serves or exits. Its jobs run at once, so it is watched a little longer. */
  async function start(db: string, login: Login, extra: NodeJS.ProcessEnv = {}) {
    const port = await freePort();
    const child = spawn('node', [path.join(ROOT, 'dist/app.js')], { cwd: work, env: backendEnv(db, login, { PORT: String(port), ...extra }) });
    running.add(child);
    let output = '';
    const exited = new Promise<void>((resolve) => child.on('close', () => resolve()));
    const started = await new Promise<boolean>((resolve) => {
      const read = (data: Buffer) => {
        output += data.toString();
        if (output.includes('Server running on')) resolve(true);
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      void exited.then(() => resolve(false));
    });
    if (started) await pause(2500);
    return {
      started,
      output: () => output,
      answers: async () => (await fetch(`http://127.0.0.1:${port}/api/no-such-route`)).status,
      stop: async () => {
        child.kill('SIGTERM');
        await exited;
        running.delete(child);
      },
    };
  }

  /** Starts, checks that it serves and that nothing was denied to it or its jobs, and stops. */
  async function startsWell(db: string, login: Login, extra: NodeJS.ProcessEnv = {}): Promise<string> {
    const backend = await start(db, login, extra);
    expect({ started: backend.started, output: backend.output() }).toMatchObject({ started: true });
    const status = await backend.answers();
    await backend.stop();
    expect([401, 404]).toContain(status); // an answer of the application itself
    expect(backend.output()).not.toMatch(BROKEN);
    return backend.output();
  }

  async function refusesToStart(db: string, login: Login, reason: RegExp, extra: NodeJS.ProcessEnv = {}): Promise<void> {
    const before = schemaDump(db);
    const backend = await start(db, login, extra);
    await backend.stop();
    expect({ started: backend.started, output: backend.output() }).toEqual({ started: false, output: expect.stringMatching(reason) });
    expect(schemaDump(db)).toBe(before);
  }

  beforeAll(async () => {
    if (!fs.existsSync(path.join(ROOT, 'dist/app.js'))) throw new Error('Run `npm run build` first: these tests start dist/app.js');
    sql('postgres', `CREATE DATABASE "${BASE}"`);
    // Development as it always was: no settings, an administrator's login, an empty database.
    expect(await startsWell(BASE, ADMIN)).not.toContain('Database schema validated');
    sql('postgres', `CREATE DATABASE "${GRANTED}" TEMPLATE "${BASE}"`);
    createApplicationRole(GRANTED, APP);
    sql('postgres', `CREATE DATABASE "${MIGRATED}" TEMPLATE "${GRANTED}"`);
    applyStructure(MIGRATED);
  });

  afterAll(() => {
    for (const child of running) child.kill('SIGKILL');
    for (const name of [...created, MIGRATED, GRANTED, BASE]) psql('postgres', ['-c', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`]);
    psql('postgres', ['-c', `DROP ROLE IF EXISTS ${APP.user}`]);
    fs.rmSync(work, { recursive: true, force: true });
  });

  describe('the order of the cutover', () => {
    it('1. validates the existing schema with the existing administrator login, and changes nothing in it', async () => {
      const db = copyOf(BASE);
      const before = schemaDump(db);
      for (const settings of [VALIDATE, { NODE_ENV: 'production' }]) {
        expect(await startsWell(db, ADMIN, settings)).toContain(`Database schema validated (login ${ADMIN.user})`);
      }
      expect(schemaDump(db)).toBe(before);
    });

    it('2. serves with the restricted role, initialises its reference data and runs its jobs', async () => {
      const db = copyOf(GRANTED);
      // Everything the bootstrap writes is missing, so the restricted role has to write it.
      sql(db, 'DELETE FROM role_permissions; DELETE FROM users; DELETE FROM permissions; DELETE FROM modules');
      const before = schemaDump(db);
      const backend = await start(db, APP, VALIDATE);
      expect({ started: backend.started, output: backend.output() }).toMatchObject({ started: true });
      const logins = sql(
        db,
        `SELECT string_agg(DISTINCT usename::text, ',') FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid() AND usename IS NOT NULL`,
      );
      await backend.stop();
      expect(logins).toBe(APP.user);
      expect(backend.output()).toContain(`Database schema validated (login ${APP.user})`);
      expect(backend.output()).not.toMatch(BROKEN);
      for (const table of ['modules', 'permissions', 'role_permissions']) {
        expect(sql(db, `SELECT COUNT(*) FROM ${table}`)).toBe(sql(BASE, `SELECT COUNT(*) FROM ${table}`));
      }
      expect(sql(db, `SELECT string_agg(email, ',') FROM users`)).toBe(SUPERADMIN);
      expect(schemaDump(db)).toBe(before);
    });

    it('3. keeps serving while the structural migration is applied, and starts again on the result', async () => {
      const db = copyOf(GRANTED);
      const backend = await start(db, APP, VALIDATE);
      expect(backend.started).toBe(true);
      applyStructure(db);
      expect([401, 404]).toContain(await backend.answers());
      await backend.stop();
      const migrated = schemaDump(db);
      for (let restart = 0; restart < 2; restart++) await startsWell(db, APP, VALIDATE);
      expect(schemaDump(db)).toBe(migrated);
    });

    it('4. never synchronises a migrated schema, or with the restricted role, whatever is configured', async () => {
      const migrated = copyOf(MIGRATED);
      const before = schemaDump(migrated);
      expect(await startsWell(migrated, APP, { DB_SCHEMA_MODE: 'sync' })).toContain('Database schema validated');
      expect(schemaDump(migrated)).toBe(before);
      expect(await startsWell(copyOf(GRANTED), APP)).toContain('Database schema validated');
    });

    it('5. refuses to serve a migrated schema with an administrator login', async () => {
      const db = copyOf(MIGRATED);
      const reason = new RegExp(`requires a restricted application login[\\s\\S]*${ADMIN.user} is a superuser`);
      for (const settings of [{}, { DB_SCHEMA_MODE: 'sync' }, VALIDATE]) await refusesToStart(db, ADMIN, reason, settings);
    });
  });

  describe('a schema that does not fit', () => {
    it.each<[string, string, RegExp]>([
      ['a missing table', 'DROP TABLE notifications', /table notifications is missing/],
      ['a missing column', 'ALTER TABLE tasks DROP COLUMN description', /column tasks\.description is missing/],
      ['a value an enum does not accept', `ALTER TYPE enum_tasks_priority RENAME VALUE 'LOW' TO 'LOWEST'`, /column tasks\.priority does not accept LOW/],
      ['a mandatory column the backend would never fill', 'ALTER TABLE tasks ADD COLUMN "mustHave" integer NOT NULL', /tasks\.mustHave is mandatory/],
      ['a table it may not read', `REVOKE SELECT ON tasks FROM ${APP.user}`, /table tasks may not be read/],
    ])('%s stops the start, is named, and is not repaired', async (_name, change, reason) => {
      const db = copyOf(GRANTED);
      sql(db, change);
      await refusesToStart(db, APP, reason, VALIDATE);
    });

    it('can be asked beforehand, without starting anything', () => {
      const ask = (db: string) => {
        const check = spawnSync('node', [path.join(ROOT, 'dist/scripts/check-schema.js')], {
          cwd: work,
          env: backendEnv(db, APP, VALIDATE),
          encoding: 'utf8',
        });
        return { status: check.status, text: check.stdout + check.stderr };
      };
      expect(ask(MIGRATED)).toEqual({ status: 0, text: expect.stringContaining('The schema fits this backend.') });
      const db = copyOf(GRANTED);
      sql(db, 'ALTER TABLE tasks DROP COLUMN description');
      expect(ask(db)).toEqual({ status: 1, text: expect.stringContaining('column tasks.description is missing') });
    });
  });

  describe('the role files', () => {
    it('the preflight reads, changes nothing, and refuses a name that is taken', () => {
      const db = copyOf(BASE);
      const before = schemaDump(db);
      expect(roleFile(db, '01-preflight.sql', 'no_such_role_yet')).toMatchObject({ ok: true, err: expect.stringContaining('preflight passed') });
      expect(schemaDump(db)).toBe(before);
      expect(roleFile(db, '01-preflight.sql')).toMatchObject(failedWith('already exists'));
      expect(roleFile(db, '02-create-role.sql')).toMatchObject(failedWith('already exists'));
    });

    it('the grants are exactly the manifest, before and after the migration, and can be applied again', () => {
      for (const db of [GRANTED, MIGRATED]) expect(roleFile(db, '04-verify-role.sql')).toMatchObject({ ok: true });
      const db = copyOf(MIGRATED);
      const before = schemaDump(db).split('\n').sort();
      expect(roleFile(db, '03-grants.sql')).toMatchObject({ ok: true });
      expect(roleFile(db, '04-verify-role.sql')).toMatchObject({ ok: true });
      expect(schemaDump(db).split('\n').sort()).toEqual(before);
    });

    it.each<[string, string, string]>([
      ['an extra right', `GRANT UPDATE ON admin_audit_logs TO ${APP.user}`, 'UPDATE on admin_audit_logs (not in the manifest)'],
      ['a missing right', `REVOKE INSERT ON tasks FROM ${APP.user}`, 'INSERT on tasks (missing)'],
      ['access to a table that nobody reviewed', `CREATE TABLE novelty (id integer); GRANT SELECT ON novelty TO ${APP.user}`, 'SELECT on novelty'],
      ['ownership', `ALTER TABLE tasks OWNER TO ${APP.user}`, `${APP.user} owns `],
    ])('the verification notices %s', (_name, change, message) => {
      const db = copyOf(GRANTED);
      sql(db, change);
      expect(roleFile(db, '04-verify-role.sql')).toMatchObject(failedWith(message));
    });

    it('a new table is closed to the application until it is in the manifest', () => {
      const db = copyOf(GRANTED);
      sql(db, 'CREATE TABLE novelty (id integer)');
      expect(psql(db, ['-c', 'SELECT * FROM novelty'], APP)).toMatchObject(failedWith('42501'));
    });

    it('covers every write on a model class and in raw SQL that the code contains', () => {
      const read = (file: string) => fs.readFileSync(path.join(ROOT, 'src', file), 'utf8');
      const registered = read('config/database.ts').split('models: [')[1].split(']')[0];
      const code = fs
        .readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ts') && !/^(__tests__|models|migrations)[\\/]/.test(f))
        .map(read)
        .join('\n');
      const reassigned = read('services/deletion.service.ts').split('REASSIGNED_COLUMNS')[1].split('];')[0];
      const needed: string[] = [];
      let tables = 0;
      for (const file of fs.readdirSync(path.join(ROOT, 'src/models'))) {
        for (const [, table, name] of read(`models/${file}`).matchAll(/tableName:\s*['"](\w+)['"][\s\S]*?class (\w+)/g)) {
          if (!new RegExp(`\\b${name}\\b`).test(registered)) continue;
          tables += 1;
          const uses = (methods: string, statement: string) =>
            new RegExp(`\\b${name}\\.(${methods})\\(|\\b${statement} "?${table}"?\\s`).test(code);
          needed.push(`${table}:SELECT`);
          if (uses('create|bulkCreate|findOrCreate|upsert', 'INSERT INTO')) needed.push(`${table}:INSERT`);
          if (uses('update|increment|decrement|upsert', 'UPDATE') || reassigned.includes(`'${table}'`)) needed.push(`${table}:UPDATE`);
          if (uses('destroy', 'DELETE FROM')) needed.push(`${table}:DELETE`);
        }
      }
      expect(tables).toBeGreaterThan(55);
      const held = sql(
        GRANTED,
        `SELECT c.relname::text || ':' || p.r FROM pg_class c CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p(r)
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND has_table_privilege('${APP.user}', c.oid, p.r)`,
      ).split('\n');
      expect(needed.filter((right) => !held.includes(right))).toEqual([]);
    });

    it('can be undone before the migration, and not while the role is in use or after it', async () => {
      const db = copyOf(BASE);
      const role: Login = { user: `startup_ci_undo_${run}`, password: APP.password };
      const before = schemaDump(db);
      createApplicationRole(db, role);
      const session = psqlAsync(db, ['-c', 'SELECT pg_sleep(4)'], role);
      await pause(1000);
      expect(roleFile(db, '05-drop-role.sql', role.user)).toMatchObject(failedWith('still connected'));
      await session;
      await pause(500);
      expect(roleFile(db, '05-drop-role.sql', role.user)).toMatchObject({ ok: true });
      expect(sql('postgres', `SELECT COUNT(*) FROM pg_roles WHERE rolname = '${role.user}'`)).toBe('0');
      expect(schemaDump(db)).toBe(before);
      expect(roleFile(copyOf(MIGRATED), '05-drop-role.sql')).toMatchObject(failedWith('requires a restricted application role'));
      expect(roleFile(db, '05-drop-role.sql', ADMIN.user)).toMatchObject(failedWith('not a restricted login role'));
    });
  });

  describe('what the restricted role cannot do', () => {
    it('has none of the administrative attributes and no membership', () => {
      expect(
        sql(
          'postgres',
          `SELECT concat_ws(',', rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolinherit,
                  (SELECT COUNT(*) FROM pg_auth_members a WHERE a.member = r.oid)) FROM pg_roles r WHERE rolname = '${APP.user}'`,
        ),
      ).toBe('t,f,f,f,f,f,f,0');
    });

    it.each<[string, string]>([
      ['create a role', 'CREATE ROLE intruder'],
      ['create a database', 'CREATE DATABASE intruder'],
      ['create a schema', 'CREATE SCHEMA intruder'],
      ['create a table', 'CREATE TABLE intruder (id integer)'],
      ['create a function', `CREATE FUNCTION public.intruder() RETURNS integer LANGUAGE sql AS 'SELECT 1'`],
      ['add a column', 'ALTER TABLE tasks ADD COLUMN intruder integer'],
      ['drop a protected column', 'ALTER TABLE tasks DROP COLUMN "deletedAt"'],
      ['retype a protected column', 'ALTER TABLE task_integrations ALTER COLUMN "referenceKind" TYPE text'],
      ['drop a protected constraint', 'ALTER TABLE task_integrations DROP CONSTRAINT task_integrations_reference_shape'],
      ['drop a protected table', 'DROP TABLE design_review_decisions CASCADE'],
      ['truncate history', 'TRUNCATE design_review_decisions CASCADE'],
      ['truncate working data', 'TRUNCATE notifications'],
      ['erase history', 'DELETE FROM design_review_decisions'],
      ['disable a protected trigger', 'ALTER TABLE tasks DISABLE TRIGGER lineage_check_task_scope'],
      ['drop a protected trigger', 'DROP TRIGGER lineage_check_legacy_copy ON task_integrations'],
      ['switch off all triggers', `SET session_replication_role = 'replica'`],
      ['drop the schema guard', 'DROP EVENT TRIGGER lineage_guard_schema'],
      ['disable the schema guard', 'ALTER EVENT TRIGGER lineage_guard_schema DISABLE'],
      ['issue an approval', `SELECT issue_lineage_approval('x-1', 'CANONICAL_LINEAGE_RECONCILIATION_V1', '${'a'.repeat(32)}', interval '1 hour')`],
      ['use an approval', `SELECT consume_lineage_approval('x-1', 'CANONICAL_LINEAGE_RECONCILIATION_V1', '${'a'.repeat(32)}', 'x')`],
      ['make a used approval usable again', 'UPDATE lineage_reconciliation_approvals SET "consumedAt" = NULL'],
      ['forge an approval', `INSERT INTO lineage_reconciliation_approvals ("approvalRef") VALUES ('forged')`],
      ['register an operator', `INSERT INTO lineage_operators ("loginRole", "userId") VALUES ('${APP.user}', 1)`],
      ['become an operator', 'SET ROLE lineage_migration_operator'],
      ['join the operators', `GRANT lineage_migration_operator TO ${APP.user}`],
      ['become the administrator', `SET ROLE ${ADMIN.user}`],
      ['impersonate the administrator', `SET SESSION AUTHORIZATION ${ADMIN.user}`],
      ['make itself a superuser', `ALTER ROLE ${APP.user} SUPERUSER`],
      ['change server settings', `ALTER SYSTEM SET work_mem = '1MB'`],
      ['read server files', `SELECT pg_read_file('/etc/passwd')`],
      ['run programs on the server', `COPY modules TO PROGRAM 'cat'`],
      ['rewrite the audit log', `UPDATE admin_audit_logs SET action = 'x'`],
      ['erase the audit log', 'DELETE FROM admin_audit_logs'],
      ['rewrite the task activity', 'UPDATE task_activity_logs SET details = NULL'],
      ['attach a privileged trigger function to a table of its own',
        'CREATE TEMP TABLE own (id integer); CREATE TRIGGER own_trigger AFTER INSERT ON own FOR EACH ROW EXECUTE FUNCTION lineage_check_task_scope()'],
    ])('cannot %s', (_name, statement) => {
      expect(psql(MIGRATED, ['-c', statement], APP)).toMatchObject(failedWith('42501'));
    });

    it('cannot give itself a right it does not have', () => {
      const db = copyOf(MIGRATED);
      // PostgreSQL only warns when the role holds some other right on the table, so the result is what counts.
      psql(db, ['-c', `GRANT UPDATE ON admin_audit_logs TO ${APP.user}`], APP);
      psql(db, ['-c', `GRANT SELECT ON lineage_operators TO ${APP.user}`], APP);
      expect(roleFile(db, '04-verify-role.sql')).toMatchObject({ ok: true });
    });

    it('finds no privileged function that everyone may call or that trusts the search path of its caller', () => {
      const functions = sql(
        MIGRATED,
        `SELECT p.proname::text || '|' || COALESCE(array_to_string(p.proconfig, ';'), '') || '|' || EXISTS (
                  SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')::text
           FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef ORDER BY 1`,
      ).split('\n');
      expect(functions.length).toBeGreaterThan(8);
      for (const line of functions) expect(line).toMatch(/^\w+\|search_path=(public|pg_catalog), pg_temp[^|]*\|false$/);
    });
  });
});
