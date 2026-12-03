import 'reflect-metadata';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProjectStatus as ProjectStatusEnum, Role, TaskType } from '../types';
import {
  ADMIN,
  Login,
  MIGRATION_DIR,
  PsqlResult,
  applyStructure,
  createApplicationRole,
  grantApplicationRole,
  mustRun,
  psql,
  psqlAsync,
  runFile,
  schemaDump,
  sql,
} from './helpers/canonical-lineage';

// Opt-in: needs CANONICAL_LINEAGE_DB_TESTS=1, a LOCAL PostgreSQL server (superuser) and the psql and pg_dump clients.
//
// The schema under test is what this backend's own models create. The fixture is synthetic: it repeats the verified
// production relationships and identifiers (02-reconcile.sql pins them) and no production content. Every test works on its
// own copy of a template database and runs the real migration files through psql.
const live = process.env.CANONICAL_LINEAGE_DB_TESTS === '1' ? describe : describe.skip;

jest.setTimeout(180_000);

const ORG = '0e18cd48-27d9-459a-9c1b-6197c5b6b9c1';
const PROJECT = 'e720d2e8-8eca-4227-9bff-accd61899ddf';
const PARENT = '612a892f-83d9-4476-a137-8b9591abe3fb';
const ORIGIN = 'eb3e1fb8-958d-48b3-b16b-c9d796afc427';
const DESIGN = '931c8ae0-fd65-4f4a-bd6f-a21a17dc951a';
const V1 = 'b4dce13f-4f88-4826-9dcf-118842314d42';
const COPY = '72fb13b2-4efc-40c8-a1f2-02c2db2696ae';
const COPY_V1 = '01d0325a-815f-4607-90cf-9feba73935c1';
const LEGACY = 'c21bf3a3-d504-4f40-a760-dbeb0cda7b8f';
const REVISION_REQUIRED = '3a41c545-a59b-4a79-ae4d-071e5d5ef27c';
const SUB_A = '28e1c80b-7c0e-412c-ba2e-98afa6ec8758';
const SUB_B = '52d4284c-40ea-47e4-a423-dc36cc32820a';
const LINK_A = 'ddbf086e-0d96-4dd2-8efa-8170d3b17919';
const LINK_B = '320c0ab9-2264-4563-b2d7-f26d9f4e0cb4';
const DANGLING = [
  'a39c0eb5-798a-4980-8ea9-223f4e440e62',
  '4936b19c-eb1b-4fbe-8bad-b5e2ec1520a9',
  '33ca7abd-1ca1-4b60-b3f4-301cd69719df',
  '76eea5c1-cc40-41a1-82e6-a6f2a42b53d2',
  '91f82342-4b59-4e7c-8d7a-115998b4b18f',
];
// Fixture-only identifiers.
const V2 = '00000000-0000-4000-8000-0000000000a2';
const ORG_B = '00000000-0000-4000-8000-0000000000b0';
const PROJECT_B = '00000000-0000-4000-8000-0000000000b1';
const PROJECT_C = '00000000-0000-4000-8000-0000000000b5';
const TASK_B = '00000000-0000-4000-8000-0000000000b2';
const DESIGN_B = '00000000-0000-4000-8000-0000000000b3';
const VERSION_B = '00000000-0000-4000-8000-0000000000b4';
const NOTICE = '00000000-0000-4000-8000-0000000000c1';

const OPERATOR_USER = 41;
const RECONCILE = 'CANONICAL_LINEAGE_RECONCILIATION_V1';
const PURGE = 'LINEAGE_PURGE_V1';

const secret = crypto.randomBytes(12).toString('hex');
const login = (user: string): Login => ({ user, password: secret });
const OPERATOR = login('lineage_ci_operator');
const PURGER = login('lineage_ci_purger');
const UNREGISTERED = login('lineage_ci_unregistered');
const APP = login('lineage_ci_app');

const run = crypto.randomBytes(4).toString('hex');
const BASE = `lineage_${run}_base`;
const MIGRATED = `lineage_${run}_migrated`;
const created: string[] = [];

function copyOf(template: string): string {
  const name = `lineage_${run}_${created.length}`;
  sql('postgres', `CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  created.push(name);
  return name;
}

/** Every row of every public table. Equal hashes mean that nothing at all changed. */
const contentHash = (db: string): string =>
  sql(
    db,
    `SELECT md5(string_agg(c.relname || query_to_xml(format(
       'SELECT md5(COALESCE(string_agg(to_jsonb(x)::text, chr(10) ORDER BY to_jsonb(x)::text), '''')) AS h FROM public.%I x', c.relname),
       false, true, '')::text, '|' ORDER BY c.relname))
     FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`,
  );

const tableHash = (db: string, table: string, where = 'true'): string =>
  sql(db, `SELECT md5(COALESCE(string_agg(to_jsonb(x)::text, chr(10) ORDER BY to_jsonb(x)::text), '')) FROM "${table}" x WHERE ${where}`);

const count = (db: string, from: string): number => Number(sql(db, `SELECT COUNT(*) FROM ${from}`));

function expectRefused(result: PsqlResult, reason: RegExp): void {
  expect({ ok: result.ok, err: result.err }).toEqual({ ok: false, err: expect.stringMatching(reason) });
}

const refused = (db: string, text: string, reason: RegExp, as: Login = ADMIN): void => expectRefused(psql(db, ['-c', text], as), reason);

/** A changed copy of an existing row: keeps every other column valid without listing it. */
const clone = (table: string, id: string, changes: Record<string, unknown>): string =>
  `INSERT INTO ${table} SELECT (jsonb_populate_record(x, '${JSON.stringify(changes)}')).* FROM ${table} x WHERE x.id = '${id}';`;

const fingerprint = (db: string): string => {
  const result = runFile(db, '06-manifest-fingerprint.sql', [], OPERATOR);
  if (!result.ok) throw new Error(result.err);
  return result.out;
};
const issue = (ref: string, print: string, scope = RECONCILE, validFor = '1 hour'): string =>
  `SELECT issue_lineage_approval('${ref}', '${scope}', '${print}', interval '${validFor}')`;
const reconcile = (db: string, ref: string, print: string, as: Login = OPERATOR): PsqlResult =>
  runFile(db, '02-reconcile.sql', [`approval_ref=${ref}`, `manifest_fingerprint=${print}`], as);

function approved(db: string, ref = 'ci-1'): string {
  const print = fingerprint(db);
  sql(db, issue(ref, print), OPERATOR);
  return print;
}

function reconciled(): string {
  const db = copyOf(MIGRATED);
  const result = reconcile(db, 'ci-1', approved(db));
  if (!result.ok) throw new Error(`reconciliation failed: ${result.err}`);
  return db;
}

/** This backend's unchanged services, connected to one database as the application's ordinary role. */
async function withBackend<T>(db: string, work: () => Promise<T>): Promise<T> {
  jest.resetModules();
  Object.assign(process.env, { DB_NAME: db, DB_USER: APP.user, DB_PASSWORD: APP.password });
  const sequelize = (await import('../config/database')).default;
  try {
    const result = await work();
    await new Promise((resolve) => setTimeout(resolve, 800)); // notices and logs that are sent after an action returns
    return result;
  } finally {
    await sequelize.close();
    Object.assign(process.env, { DB_USER: ADMIN.user, DB_PASSWORD: ADMIN.password });
  }
}

/**
 * The backend deployed before schema validation synchronises at startup, which needs ownership of its tables. The application's
 * role therefore owns them for this one step only, and is the restricted role again afterwards.
 */
async function asTableOwner<T>(db: string, work: () => Promise<T>): Promise<T> {
  const give = (to: string, which: string) =>
    sql(
      db,
      `DO $$ DECLARE t record; BEGIN
         FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND ${which} LOOP
           EXECUTE format('ALTER TABLE public.%I OWNER TO ${to}', t.relname);
         END LOOP; END $$`,
    );
  sql(db, `GRANT CREATE ON SCHEMA public TO ${APP.user}`);
  give(APP.user, `has_table_privilege('${APP.user}', c.oid, 'SELECT')`);
  try {
    return await withBackend(db, work);
  } finally {
    give(ADMIN.user, `c.relowner = '${APP.user}'::regrole`);
    sql(db, `REVOKE CREATE ON SCHEMA public FROM ${APP.user}`);
    grantApplicationRole(db, APP);
  }
}

/** What app.ts of that backend does to the schema at every start: a plain sync(). */
const startBackend = (db: string, prepare?: () => Promise<void>): Promise<string> =>
  asTableOwner(db, async () => {
    await prepare?.();
    return outcome(async () => (await import('../config/database')).default.sync());
  });

/** The same backend, whose models also declare the six new columns. A fixture, not the release that validates the schema. */
async function declareNewColumns(): Promise<void> {
  const { DataType } = await import('sequelize-typescript');
  const { Task } = await import('../models/task.model');
  const { TaskIntegration } = await import('../models/task-integration.model');
  const date = { type: DataType.DATE, allowNull: true };
  const integer = { type: DataType.INTEGER, allowNull: true };
  Object.assign(Task.rawAttributes, { deletedAt: { ...date }, deletedBy: { ...integer } });
  Object.assign(TaskIntegration.rawAttributes, {
    referenceKind: { type: DataType.STRING(16), allowNull: true },
    canonicalDeliverableId: { type: DataType.UUID, allowNull: true },
    withdrawnAt: { ...date },
    withdrawnBy: { ...integer },
  });
  for (const model of [Task, TaskIntegration]) (model as unknown as { refreshAttributes(): void }).refreshAttributes();
}

/** Every constraint and index in the schema, by name. */
const schemaObjects = (db: string): string[] =>
  sql(
    db,
    `SELECT conrelid::regclass::text || '.' || conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace
     UNION SELECT 'index ' || indexname FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`,
  ).split('\n');

/**
 * The full definition of everything this migration added. Catalog columns are cast to text explicitly: PostgreSQL has no
 * unique || operator for its internal "char" type (tgenabled, evtenabled).
 */
const lineageObjects = (db: string): string =>
  sql(
    db,
    `SELECT o FROM (
     SELECT 'column ' || table_name::text || '.' || column_name::text || ' ' || data_type::text || ' ' || is_nullable::text
            || ' ' || COALESCE(column_default::text, '') AS o
       FROM information_schema.columns WHERE table_schema = 'public'
        AND ((table_name, column_name) IN (('tasks','deletedAt'), ('tasks','deletedBy'), ('task_integrations','referenceKind'),
               ('task_integrations','canonicalDeliverableId'), ('task_integrations','withdrawnAt'), ('task_integrations','withdrawnBy'))
          OR table_name ~ '^(lineage_|design_lineage_|design_review_decisions|design_revision_rounds|task_assignment_events|task_integration_quarantine)')
     UNION ALL SELECT 'constraint ' || conrelid::regclass::text || '.' || conname::text || ' ' || pg_get_constraintdef(oid) || ' ' || convalidated::text
       FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype <> 't'
        AND (conname ~ '^(lineage_|design_lineage_|design_review_|design_revision_rounds_|task_assignment_events_|task_integration)' OR conname = 'tasks_deleted_shape')
     UNION ALL SELECT 'index ' || indexrelid::regclass::text || ' ' || pg_get_indexdef(indexrelid) || ' ' || indisvalid::text
            || ' ' || COALESCE(obj_description(indexrelid, 'pg_class'), '')
       FROM pg_index WHERE obj_description(indexrelid, 'pg_class') = 'flowtrium:canonical-lineage' OR indexrelid::regclass::text ~ '^design_re(view_decisions|vision_rounds)'
     UNION ALL SELECT 'trigger ' || pg_get_triggerdef(oid) || ' ' || tgenabled::text FROM pg_trigger WHERE tgname ~ '^lineage_'
     UNION ALL SELECT 'event trigger ' || evtname::text || ' ' || evtevent::text || ' ' || evtfoid::regproc::text || ' ' || evtenabled::text FROM pg_event_trigger
     ) objects ORDER BY o COLLATE "C"`,
  );

/** 'ok', or the PostgreSQL error code, or the message. */
async function outcome(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return 'ok';
  } catch (error) {
    const failure = error as { original?: { code?: string }; message?: string };
    return failure.original?.code ?? failure.message ?? 'unknown';
  }
}

const oldDeleteTask = (db: string, taskId: string): Promise<string> =>
  withBackend(db, async () => {
    const tasks = await import('../services/task.service');
    return outcome(() => tasks.deleteTask(Role.OWNER, 2, ORG, taskId));
  });
const oldPurgeOrganization = (db: string): Promise<string> => {
  sql(db, `UPDATE organization_settings SET "deletionScheduledFor" = now() - interval '1 day' WHERE id = '${ORG}'`);
  return withBackend(db, async () => {
    const deletion = await import('../services/deletion.service');
    return outcome(() => deletion.purgeOrganization(ORG, 'ci@lineage.test'));
  });
};
const oldPurgeUser = (db: string, userId: number): Promise<string> => {
  sql(db, `UPDATE users SET "deletionScheduledFor" = now() - interval '1 day' WHERE id = ${userId}`);
  return withBackend(db, async () => {
    const deletion = await import('../services/deletion.service');
    return outcome(() => deletion.purgeUser(userId, 'ci@lineage.test'));
  });
};

async function buildFixture(): Promise<void> {
  Object.assign(process.env, { DB_NAME: BASE });
  const sequelize = (await import('../config/database')).default;
  await sequelize.sync();
  await (await import('../bootstrap')).bootstrapData();
  const { Role: RoleModel } = await import('../models/role.model');
  const { User } = await import('../models/user.model');
  const { OrganizationSetting } = await import('../models/organization.model');
  const { ProjectStatus } = await import('../models/project-status.model');
  const { Project } = await import('../models/project.model');
  const { Task } = await import('../models/task.model');
  const { TaskDeliverable } = await import('../models/task-deliverable.model');
  const { TaskDeliverableVersion } = await import('../models/task-deliverable-version.model');
  const { TaskIntegration } = await import('../models/task-integration.model');
  const { DesignRevisionSubtask } = await import('../models/design-revision-subtask.model');
  const { TaskMember } = await import('../models/task-member.model');
  const { TaskActivityLog } = await import('../models/task-activity-log.model');
  const { Notification } = await import('../models/notification.model');
  const { createDefaultTaskStatuses } = await import('../services/task-status.service');

  const roleId = async (name: string): Promise<number> => (await RoleModel.findOne({ where: { name, isSystem: true } }))!.id;
  const roles = { owner: await roleId('Owner'), manager: await roleId('Manager'), employee: await roleId('Employee') };
  await OrganizationSetting.create({ id: ORG, companyName: 'Synthetic tenant', businessAddress: 'Test' });
  await OrganizationSetting.create({ id: ORG_B, companyName: 'Other synthetic tenant', businessAddress: 'Test' });
  const people: Array<[number, string, number]> = [
    [2, 'owner', roles.owner],
    [3, 'lead', roles.manager],
    [7, 'designer', roles.employee],
    [OPERATOR_USER, 'operator', roles.owner],
  ];
  for (const [id, name, role] of people) {
    await User.create({
      id,
      firstName: name,
      lastName: 'Test',
      name: `${name} Test`,
      phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`,
      email: `${name}@lineage.test`,
      organizationId: ORG,
      roleId: role,
      status: 'ACTIVE',
    });
  }
  await createDefaultTaskStatuses(ORG, 2);
  await sequelize.query(`UPDATE task_statuses SET id = '${REVISION_REQUIRED}' WHERE "organizationId" = '${ORG}' AND name = 'Revision Required'`);
  const { TaskStatus } = await import('../models/task-status.model');
  const status = Object.fromEntries((await TaskStatus.findAll({ where: { organizationId: ORG } })).map((s) => [s.name, s.id as string]));

  const projectStatus = await ProjectStatus.create({
    organizationId: ORG,
    name: 'Active',
    color: '#000000',
    sortOrder: 1,
    isDefault: true,
    createdBy: 2,
  });
  await Project.create({
    id: PROJECT,
    organizationId: ORG,
    projectCode: 'PRJ-LINEAGE',
    name: 'Synthetic project',
    statusId: projectStatus.id,
    status: ProjectStatusEnum.ACTIVE,
    ownerId: 2,
    managerId: 2,
    createdBy: 2,
  });

  const task = (id: string, title: string, parentTaskId: string | null, assigneeId: number, statusName: string, extra: object = {}) =>
    Task.create({
      id,
      organizationId: ORG,
      projectId: PROJECT,
      parentTaskId,
      title,
      assigneeId,
      assignedBy: 2,
      createdBy: 2,
      statusId: status[statusName],
      taskType: TaskType.TASK,
      priority: 'MEDIUM',
      progress: 0,
      ...extra,
    });
  await task(PARENT, 'Parent', null, 3, 'Assigned');
  await task(ORIGIN, 'Original subtask', PARENT, 7, 'Under Review', { assignedBy: 3, createdBy: 3, progress: 50, deadline: '2026-12-15' });
  await task(SUB_A, 'Unnecessary revision A', PARENT, 3, 'Pending', { description: 'Copied feedback' });
  await task(SUB_B, 'Unnecessary revision B', PARENT, 7, 'Pending', { description: 'Copied feedback' });

  const design = (id: string, taskId: string, approvalStatus: string) =>
    TaskDeliverable.create({
      id,
      organizationId: ORG,
      taskId,
      name: 'Synthetic design',
      requiresApproval: true,
      approvalStatus,
      latestVersionNumber: 1,
      createdBy: 3,
    });
  await design(DESIGN, ORIGIN, 'APPROVED');
  await design(COPY, PARENT, 'CHANGES_REQUESTED');
  const version = (id: string, deliverableId: string, facts: object) =>
    TaskDeliverableVersion.create({
      id,
      organizationId: ORG,
      deliverableId,
      versionNumber: 1,
      originalName: 'design.png',
      storageKey: 'synthetic/design.png',
      driveFileId: 'synthetic-drive-file',
      uploadedBy: 7,
      ...facts,
    });
  await version(V1, DESIGN, {
    approvalStatus: 'APPROVED',
    submittedBy: 7,
    submittedAt: new Date('2026-12-02T11:30:00.000Z'),
    decidedBy: 3,
    decidedAt: new Date('2026-12-02T11:40:34.233Z'),
    decisionComment: 'Good',
  });
  await version(COPY_V1, COPY, {
    approvalStatus: 'CHANGES_REQUESTED',
    submittedBy: 3,
    submittedAt: new Date('2026-12-02T11:40:57.838Z'),
    decidedBy: 2,
    decidedAt: new Date('2026-12-02T11:41:16.110Z'),
    decisionComment: 'Please revise',
  });

  await TaskIntegration.create({
    id: LEGACY,
    organizationId: ORG,
    parentTaskId: PARENT,
    subtaskId: ORIGIN,
    sourceVersionId: V1,
    deliverableId: COPY,
    integratedBy: 3,
  });
  for (const id of DANGLING) {
    await TaskIntegration.create({
      id,
      organizationId: ORG,
      parentTaskId: crypto.randomUUID(),
      subtaskId: crypto.randomUUID(),
      sourceVersionId: crypto.randomUUID(),
      deliverableId: crypto.randomUUID(),
      integratedBy: 3,
    });
  }
  for (const [id, subtaskId, assignee] of [[LINK_A, SUB_A, 3], [LINK_B, SUB_B, 7]] as const) {
    await DesignRevisionSubtask.create({
      id,
      organizationId: ORG,
      taskId: PARENT,
      deliverableId: COPY,
      versionId: COPY_V1,
      subtaskId,
      idempotencyKey: `synthetic-${assignee}`,
      createdBy: 2,
    });
    await TaskMember.create({ organizationId: ORG, taskId: subtaskId, userId: assignee });
    // As createSubtask writes them: one row on the parent that names the subtask, one on the subtask itself.
    await TaskActivityLog.create({ organizationId: ORG, taskId: PARENT, userId: 2, action: 'SUBTASK_CREATED', details: { subtaskId } });
    await TaskActivityLog.create({
      organizationId: ORG,
      taskId: subtaskId,
      userId: 2,
      action: 'ASSIGNED',
      details: { field: 'assigneeId', old: null, new: assignee },
    });
  }
  await Notification.create({
    id: NOTICE,
    organizationId: ORG,
    userId: 7,
    actorId: 2,
    type: 'TASK_ASSIGNED',
    title: 'Subtask assigned',
    message: 'Synthetic notice',
    taskId: SUB_B,
    projectId: PROJECT,
  });
  await sequelize.close();
}

live('canonical design lineage: migration, authorisation, reconciliation and rollback (PostgreSQL)', () => {
  const originalEnv = { ...process.env };
  const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'flowtrium-lineage-'));

  beforeAll(async () => {
    Object.assign(process.env, {
      JWT_ACCESS_SECRET: 'lineage-db-access-secret',
      JWT_REFRESH_SECRET: 'lineage-db-refresh-secret',
      UPLOAD_DIR: uploads,
    });
    mustRun('postgres', '00-roles.sql');
    for (const who of [OPERATOR, PURGER, UNREGISTERED]) {
      sql('postgres', `CREATE ROLE ${who.user} LOGIN PASSWORD '${who.password}'`);
    }
    sql('postgres', `GRANT lineage_migration_operator TO ${OPERATOR.user}; GRANT lineage_purge_operator TO ${PURGER.user}`);

    sql('postgres', `CREATE DATABASE "${BASE}"`);
    await buildFixture();
    // The administrator owns everything; the backend's role has the reviewed grants and nothing else.
    createApplicationRole(BASE, APP);
    sql('postgres', `CREATE DATABASE "${MIGRATED}" TEMPLATE "${BASE}"`);
    applyStructure(MIGRATED);
    sql(
      MIGRATED,
      `INSERT INTO lineage_operators ("loginRole", "userId") VALUES ('${OPERATOR.user}', ${OPERATOR_USER}), ('${PURGER.user}', ${OPERATOR_USER})`,
    );
  });

  afterAll(() => {
    for (const name of [...created, MIGRATED, BASE]) psql('postgres', ['-c', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`]);
    fs.rmSync(uploads, { recursive: true, force: true });
    process.env = originalEnv;
  });

  // ---------------------------------------------------------------------------------------------------------- structure
  describe('structural migration', () => {
    it('adds the expected columns and changes no existing row', () => {
      expect(
        sql(
          MIGRATED,
          `SELECT string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable, ', ' ORDER BY table_name, column_name)
             FROM information_schema.columns WHERE table_schema = 'public'
              AND ((table_name = 'tasks' AND column_name LIKE 'deleted%')
                OR (table_name = 'task_integrations' AND column_name IN ('referenceKind','canonicalDeliverableId','withdrawnAt','withdrawnBy')))`,
        ),
      ).toBe(
        'task_integrations.canonicalDeliverableId:uuid:YES, task_integrations.referenceKind:character varying:YES, ' +
          'task_integrations.withdrawnAt:timestamp with time zone:YES, task_integrations.withdrawnBy:integer:YES, ' +
          'tasks.deletedAt:timestamp with time zone:YES, tasks.deletedBy:integer:YES',
      );
      for (const table of ['projects', 'task_deliverables', 'task_deliverable_versions', 'design_revision_subtasks', 'task_activity_logs']) {
        expect(tableHash(MIGRATED, table)).toBe(tableHash(BASE, table));
      }
      const withoutNew = (db: string, table: string, columns: string) =>
        sql(db, `SELECT md5(string_agg((to_jsonb(x) - ARRAY[${columns}])::text, ',' ORDER BY x.id)) FROM ${table} x`);
      for (const [table, columns] of [
        ['tasks', `'deletedAt','deletedBy'`],
        ['task_integrations', `'referenceKind','canonicalDeliverableId','withdrawnAt','withdrawnBy'`],
      ]) {
        expect(withoutNew(MIGRATED, table, columns)).toBe(withoutNew(BASE, table, columns));
      }
    });

    it('leaves no invalid index and no unvalidated constraint', () => {
      expect(count(MIGRATED, 'pg_index WHERE NOT indisvalid')).toBe(0);
      expect(count(MIGRATED, `pg_constraint WHERE NOT convalidated AND connamespace = 'public'::regnamespace`)).toBe(0);
    });

    it('puts no trigger on an existing table that depends on a column, because every backend start retypes the columns', () => {
      const triggers = `pg_trigger WHERE tgname LIKE 'lineage%' AND tgrelid IN ('tasks'::regclass, 'projects'::regclass, 'task_integrations'::regclass)`;
      expect(count(MIGRATED, triggers)).toBe(3);
      expect(count(MIGRATED, `${triggers} AND (tgattr::text <> '' OR tgqual IS NOT NULL)`)).toBe(0);
    });

    it('is compared by an inventory that covers every kind of object, and notices a disabled rule', () => {
      const db = copyOf(MIGRATED);
      const before = lineageObjects(db);
      for (const kind of ['column', 'constraint', 'index', 'trigger', 'event trigger']) {
        expect(before).toMatch(new RegExp(`^${kind} `, 'm'));
      }
      sql(db, 'ALTER TABLE tasks DISABLE TRIGGER lineage_check_task_scope');
      const withoutRule = lineageObjects(db);
      expect(withoutRule).not.toBe(before);
      sql(db, 'ALTER EVENT TRIGGER lineage_guard_schema DISABLE');
      expect(lineageObjects(db)).not.toBe(withoutRule);
    });

    it('refuses a second run of the structure and changes nothing', () => {
      const db = copyOf(MIGRATED);
      const before = contentHash(db);
      expectRefused(runFile(db, '01-structure.sql'), /already applied/);
      expect(contentHash(db)).toBe(before);
    });

    it('reruns the index and validation parts safely', () => {
      const db = copyOf(MIGRATED);
      const indexes = `SELECT string_agg(indexdef, ';' ORDER BY indexname) FROM pg_indexes WHERE schemaname = 'public'`;
      const before = sql(db, indexes);
      for (const part of ['parts/a-keys.sql', 'parts/c-partial-keys.sql', 'parts/d-validate.sql']) mustRun(db, part);
      expect(sql(db, indexes)).toBe(before);
    });

    it('uses an equivalent index that already exists instead of adding a duplicate', () => {
      const db = copyOf(BASE);
      sql(db, 'CREATE UNIQUE INDEX already_there ON tasks ("organizationId", id)');
      applyStructure(db);
      expect(count(db, `pg_class WHERE relname = 'tasks_id_organization_key'`)).toBe(0);
    });

    it('stops on an index of the same name with another definition, before creating anything', () => {
      const db = copyOf(BASE);
      sql(db, 'CREATE INDEX tasks_id_organization_key ON tasks ("organizationId")');
      const before = count(db, 'pg_class');
      expectRefused(runFile(db, '01-structure.sql'), /incompatible definition/);
      expect(count(db, 'pg_class')).toBe(before);
    });

    it('recovers from an interrupted part A', () => {
      const db = copyOf(BASE);
      mustRun(db, 'parts/a-keys.sql');
      // What an interrupted CREATE INDEX CONCURRENTLY leaves behind, plus one key that was never reached.
      sql(db, `UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'tasks_id_parent_organization_key'::regclass`);
      sql(db, 'DROP INDEX projects_id_organization_key');
      expectRefused(runFile(db, 'parts/a-keys.sql'), /is invalid/);
      sql(db, 'DROP INDEX CONCURRENTLY tasks_id_parent_organization_key');
      applyStructure(db);
      expect(count(db, 'pg_index WHERE NOT indisvalid')).toBe(0);
    });

    it('recovers from a part C build that really failed on duplicate rows', () => {
      const db = copyOf(BASE);
      sql(db, clone('task_integrations', LEGACY, { id: V2 }));
      mustRun(db, 'parts/a-keys.sql');
      mustRun(db, 'parts/b-structure.sql');
      expectRefused(runFile(db, 'parts/c-partial-keys.sql'), /23505/);
      expect(count(db, 'pg_index WHERE NOT indisvalid')).toBe(1);
      sql(db, `DELETE FROM task_integrations WHERE id = '${V2}'`);
      expectRefused(runFile(db, 'parts/c-partial-keys.sql'), /task_integrations_legacy_source_key is invalid/);
      sql(db, 'DROP INDEX CONCURRENTLY task_integrations_legacy_source_key');
      mustRun(db, 'parts/c-partial-keys.sql');
      mustRun(db, 'parts/d-validate.sql');
      expect(count(db, 'pg_index WHERE NOT indisvalid')).toBe(0);
    });
  });

  // ------------------------------------------------------------------------------------------------------- integrity rules
  describe('integrity rules', () => {
    let db = '';
    const APPROVAL = '00000000-0000-4000-8000-0000000000d1';
    const REJECTION = '00000000-0000-4000-8000-0000000000d2';
    const ROUND = '00000000-0000-4000-8000-0000000000e1';
    const decision = (changes: Record<string, unknown>): string => {
      const row: Record<string, unknown> = {
        organizationId: ORG,
        deliverableId: DESIGN,
        versionId: V1,
        reviewTaskId: ORIGIN,
        stageKey: 'future_stage',
        decision: 'APPROVED',
        decidedBy: 3,
        decidedAt: '2026-12-02T12:00:00Z',
        ...changes,
      };
      return insert('design_review_decisions', row);
    };
    const round = (changes: Record<string, unknown>): string =>
      insert('design_revision_rounds', {
        organizationId: ORG,
        deliverableId: DESIGN,
        originTaskId: ORIGIN,
        roundNumber: 9,
        status: 'OPEN',
        answersVersionId: V1,
        openedByDecisionId: REJECTION,
        openedBy: 2,
        openedAt: '2026-12-02T12:00:00Z',
        ...changes,
      });
    const event = (changes: Record<string, unknown>): string =>
      insert('task_assignment_events', { organizationId: ORG, taskId: ORIGIN, actorId: 3, source: 'LIVE', ...changes });
    const integration = (changes: Record<string, unknown>): string =>
      insert('task_integrations', {
        id: crypto.randomUUID(),
        organizationId: ORG,
        parentTaskId: PARENT,
        subtaskId: ORIGIN,
        sourceVersionId: V1,
        deliverableId: DESIGN,
        integratedBy: 3,
        createdAt: '2026-12-02T12:00:00Z',
        updatedAt: '2026-12-02T12:00:00Z',
        ...changes,
      });
    function insert(table: string, row: Record<string, unknown>): string {
      const columns = Object.keys(row);
      const value = (v: unknown) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v)}'`);
      return `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map((c) => value(row[c])).join(', ')})`;
    }

    beforeAll(() => {
      db = copyOf(MIGRATED);
      sql(
        db,
        clone('task_deliverable_versions', V1, { id: V2, versionNumber: 2, approvalStatus: 'PENDING_APPROVAL', decidedBy: null, decidedAt: null }) +
          clone('projects', PROJECT, { id: PROJECT_B, organizationId: ORG_B, projectCode: 'PRJ-B' }) +
          clone('projects', PROJECT, { id: PROJECT_C, projectCode: 'PRJ-C' }) +
          clone('tasks', PARENT, { id: TASK_B, organizationId: ORG_B, projectId: PROJECT_B }) +
          clone('task_deliverables', DESIGN, { id: DESIGN_B, organizationId: ORG_B, taskId: TASK_B }) +
          clone('task_deliverable_versions', V1, { id: VERSION_B, organizationId: ORG_B, deliverableId: DESIGN_B }),
      );
      sql(db, decision({ id: APPROVAL, stageKey: 'manager' }));
      sql(db, decision({ id: REJECTION, stageKey: 'owner', decision: 'REJECTED', decidedBy: 2 }));
      sql(db, round({ id: ROUND, roundNumber: 1 }));
    });

    it.each<[string, () => string, RegExp]>([
      ['a canonical reference without a canonical design', () => integration({ referenceKind: 'CANONICAL' }), /23514/],
      ['a canonical reference to two designs', () => integration({ referenceKind: 'CANONICAL', canonicalDeliverableId: COPY }), /23514/],
      ['a legacy reference with a canonical design', () => integration({ referenceKind: 'LEGACY_COPY', deliverableId: COPY, canonicalDeliverableId: COPY }), /23514/],
      ['an unknown reference kind', () => integration({ referenceKind: 'OTHER', deliverableId: COPY }), /23514/],
      ['a canonical design of another subtask',
        () => integration({ referenceKind: 'CANONICAL', canonicalDeliverableId: DESIGN, subtaskId: SUB_A }), /23503/],
      ['a canonical design of another tenant',
        () => integration({ referenceKind: 'CANONICAL', deliverableId: DESIGN_B, canonicalDeliverableId: DESIGN_B, subtaskId: TASK_B }), /23503/],
      ['a source version of another design',
        () => integration({ referenceKind: 'CANONICAL', canonicalDeliverableId: DESIGN, sourceVersionId: COPY_V1 }), /23503/],
      ['a legacy copy that is not a design of the named parent', () => integration({ deliverableId: DESIGN }), /not a design of the named parent/],
      ['a legacy copy redirected to a design of another task', () => `UPDATE task_integrations SET "deliverableId" = '${DESIGN}' WHERE id = '${LEGACY}'`, /not a design of the named parent/],
      ['a half-recorded withdrawal', () => `UPDATE task_integrations SET "withdrawnAt" = now() WHERE id = '${LEGACY}'`, /23514/],
      ['a half-recorded soft deletion', () => `UPDATE tasks SET "deletedAt" = now() WHERE id = '${SUB_A}'`, /23514/],
      ['a subtask in another project than its parent', () => `UPDATE tasks SET "projectId" = '${PROJECT_B}' WHERE id = '${ORIGIN}'`, /23503/],
      ['a parent moved away from its subtasks', () => `UPDATE tasks SET "projectId" = '${PROJECT_C}' WHERE id = '${PARENT}'`, /23503/],
      ['a project moved to another tenant than its tasks', () => `UPDATE projects SET "organizationId" = '${ORG_B}' WHERE id = '${PROJECT}'`, /23503/],
      ['a task in a project of another tenant', () => `UPDATE tasks SET "organizationId" = '${ORG_B}' WHERE id = '${PARENT}'`, /23503/],

      ['a decision on a version of another design', () => decision({ deliverableId: COPY, reviewTaskId: PARENT }), /23503/],
      ['a decision recorded under another tenant', () => decision({ organizationId: ORG_B }), /23503/],
      ['a decision in an unrelated review context', () => decision({ reviewTaskId: SUB_A }), /no current claim/],
      ['a decision by a parent that only holds a legacy copy', () => decision({ reviewTaskId: PARENT }), /no current claim/],
      ['a decision on a draft',
        () => `UPDATE task_deliverable_versions SET "submittedAt" = NULL WHERE id = '${V2}'; ${decision({ versionId: V2 })}`, /never submitted/],
      ['a malformed stage', () => decision({ stageKey: 'Not A Stage' }), /23514/],
      ['a second current decision in the same slot', () => decision({ stageKey: 'manager' }), /23505/],
      ['live provenance with a legacy version', () => decision({ legacyVersionId: V1 }), /23514/],
      ['legacy provenance without a legacy version', () => decision({ provenance: 'LEGACY_VERSION_FIELDS' }), /23514/],
      ['legacy provenance from another version', () => decision({ provenance: 'LEGACY_VERSION_FIELDS', legacyVersionId: V2 }), /23514/],
      ['copy provenance from another tenant',
        () => decision({ provenance: 'LEGACY_COPY_VERSION_FIELDS', legacyVersionId: VERSION_B }), /not a copy of this version|23503/],
      ['copy provenance from a version that is no copy',
        () => decision({ provenance: 'LEGACY_COPY_VERSION_FIELDS', legacyVersionId: V2 }), /not a copy of this version/],

      ['a round opened by an approval', () => round({ openedByDecisionId: APPROVAL }), /only a rejection or a change request/],
      ['a second round for the same decision', () => round({}), /23505/],
      ['a round on a task that does not own the design',
        () => `${decision({ id: VERSION_B, deliverableId: COPY, versionId: COPY_V1, reviewTaskId: PARENT, decision: 'REJECTED' })};
               ${round({ deliverableId: COPY, answersVersionId: COPY_V1, openedByDecisionId: VERSION_B, originTaskId: ORIGIN })}`, /23503/],
      ['a round in an impossible state', () => round({ status: 'IN_REVIEW' }), /23514/],
      ['a round answered by the version it sent back',
        () => `UPDATE design_revision_rounds SET status = 'IN_REVIEW', "submittedVersionId" = '${V1}', "submittedBy" = 7, "submittedAt" = now()
                WHERE id = '${ROUND}'`, /newer than the one sent back/],
      ['a round answered by a version of another design',
        () => `UPDATE task_deliverable_versions SET "versionNumber" = 5 WHERE id = '${COPY_V1}';
               UPDATE design_revision_rounds SET status = 'IN_REVIEW', "submittedVersionId" = '${COPY_V1}', "submittedBy" = 7, "submittedAt" = now()
                WHERE id = '${ROUND}'`, /23503/],
      ['a round that skips review', () => `UPDATE design_revision_rounds SET status = 'RESOLVED', "submittedVersionId" = '${V2}',
                "submittedBy" = 7, "submittedAt" = now(), "closedAt" = now() WHERE id = '${ROUND}'`, /not rewritten/],

      ['a creation event with a previous assignee',
        () => event({ eventType: 'CREATED_WITH_ASSIGNEE', previousAssigneeId: 3, newAssigneeId: 7 }), /23514/],
      ['a reassignment to the same person', () => event({ eventType: 'REASSIGNED', previousAssigneeId: 7, newAssigneeId: 7 }), /23514/],
      ['an unassignment with a new assignee', () => event({ eventType: 'UNASSIGNED', previousAssigneeId: 7, newAssigneeId: 3 }), /23514/],
      ['a revision reassignment without a round', () => event({ eventType: 'REVISION_REASSIGNED', previousAssigneeId: 7, newAssigneeId: 3 }), /23514/],
      ['an assignment event for a round of another task',
        () => event({ taskId: SUB_A, eventType: 'REVISION_REASSIGNED', previousAssigneeId: 7, newAssigneeId: 3, revisionRoundId: ROUND }), /23503/],
      ['an assignment event under another tenant',
        () => event({ organizationId: ORG_B, eventType: 'REASSIGNED', previousAssigneeId: 7, newAssigneeId: 3 }), /23503/],
    ])('refuses %s', (_name, statement, reason) => {
      const before = contentHash(db);
      refused(db, statement(), reason);
      expect(contentHash(db)).toBe(before);
    });

    it('keeps two decisions on one version at different stages', () => {
      expect(count(db, `design_review_decisions WHERE "versionId" = '${V1}' AND "supersededAt" IS NULL`)).toBe(2);
    });

    it('sends a round back and opens the next one in a single transaction, and never two active rounds', () => {
      const own = copyOf(MIGRATED);
      const next = '00000000-0000-4000-8000-0000000000d3';
      sql(own, clone('task_deliverable_versions', V1, { id: V2, versionNumber: 2 }));
      sql(own, decision({ id: REJECTION, stageKey: 'owner', decision: 'REJECTED' }));
      sql(own, round({ id: ROUND, roundNumber: 1 }));
      sql(own, `UPDATE design_revision_rounds SET status = 'IN_REVIEW', "submittedVersionId" = '${V2}', "submittedBy" = 7, "submittedAt" = now()`);
      const sentBack = decision({ id: next, versionId: V2, revisionRoundId: ROUND, stageKey: 'owner', decision: 'CHANGES_REQUESTED' });
      const second = round({ roundNumber: 2, answersVersionId: V2, openedByDecisionId: next });
      refused(own, `${sentBack}; ${second}`, /23505[\s\S]*design_revision_rounds_active_key/);
      sql(own, `${sentBack}; UPDATE design_revision_rounds SET status = 'SENT_BACK', "closedAt" = now() WHERE id = '${ROUND}'; ${second}`);
      expect(sql(own, 'SELECT string_agg(status, \',\' ORDER BY "roundNumber") FROM design_revision_rounds')).toBe('SENT_BACK,OPEN');
    });

    it('supersedes a decision without rewriting it, once', () => {
      const own = copyOf(db);
      const before = tableHash(own, 'design_review_decisions', `id = '${REJECTION}'`);
      const replacement = '00000000-0000-4000-8000-0000000000d4';
      const supersede = (id: string) => `SELECT supersede_design_decision('${APPROVAL}', '${id}', 'REJECTED', 'Changed', 3, now())`;
      sql(own, supersede(replacement));
      expect(sql(own, `SELECT decision || ':' || ("supersededAt" IS NOT NULL) || ':' || "supersededById" FROM design_review_decisions WHERE id = '${APPROVAL}'`))
        .toBe(`APPROVED:true:${replacement}`);
      expect(tableHash(own, 'design_review_decisions', `id = '${REJECTION}'`)).toBe(before);
      refused(own, supersede(V2), /not a current decision/);
    });

    it.each<[string, () => string]>([
      ['rewriting a decision', () => `UPDATE design_review_decisions SET decision = 'REJECTED' WHERE id = '${APPROVAL}'`],
      ['rewriting a decision while superseding it',
        () => `UPDATE design_review_decisions SET "supersededAt" = now(), "decisionComment" = 'x' WHERE id = '${APPROVAL}'`],
      ['deleting a decision', () => `DELETE FROM design_review_decisions WHERE id = '${APPROVAL}'`],
      ['deleting a round', () => `DELETE FROM design_revision_rounds WHERE id = '${ROUND}'`],
      ['renumbering a round', () => `UPDATE design_revision_rounds SET "roundNumber" = 7 WHERE id = '${ROUND}'`],
      ['truncating the history', () => 'TRUNCATE design_review_decisions CASCADE'],
      ['rewriting an assignment event',
        () => `${event({ eventType: 'REASSIGNED', previousAssigneeId: 3, newAssigneeId: 7 })}; UPDATE task_assignment_events SET "newAssigneeId" = 2`],
      ['deleting an assignment event',
        () => `${event({ eventType: 'REASSIGNED', previousAssigneeId: 3, newAssigneeId: 7 })}; DELETE FROM task_assignment_events`],
      ['switching on the purge setting by hand, even as a superuser',
        () => `SET flowtrium.lineage_purge = 'on'; DELETE FROM design_review_decisions WHERE id = '${APPROVAL}'`],
    ])('refuses %s', (_name, statement) => {
      const before = contentHash(db);
      refused(db, statement(), /history is (kept|not rewritten)/);
      expect(contentHash(db)).toBe(before);
    });
  });

  // ---------------------------------------------------------------------------------------------------------- authorisation
  describe('approval authority', () => {
    it('records the operator behind the session, not a claimed identity', () => {
      const db = copyOf(MIGRATED);
      approved(db);
      expect(sql(db, 'SELECT "issuedByLogin" || \':\' || "issuedByUserId" FROM lineage_reconciliation_approvals')).toBe(`${OPERATOR.user}:${OPERATOR_USER}`);
    });

    it.each<[string, Login, RegExp]>([
      ['the application role', APP, /42501|permission denied/],
      ['an operator login that is not registered to a person', UNREGISTERED, /not registered to an active user/],
      ['a purge operator', PURGER, /not a member of lineage_migration_operator/],
      ['a shared superuser login', ADMIN, /superuser login does not identify an operator/],
    ])('refuses issuance by %s', (_name, who, reason) => {
      const db = copyOf(MIGRATED);
      // An unregistered operator really can write columns through the group. Confine that unsafe fixture to this refusal test;
      // keeping it as a writer in every other database would correctly block the activation boundary now.
      if (who === UNREGISTERED) sql('postgres', `GRANT lineage_migration_operator TO ${who.user}`);
      try {
        refused(db, issue('ci-1', 'a'.repeat(32)), reason, who);
      } finally {
        if (who === UNREGISTERED) sql('postgres', `REVOKE lineage_migration_operator FROM ${who.user}`);
      }
      expect(count(db, 'lineage_reconciliation_approvals')).toBe(0);
    });

    it('refuses an operator whose account is inactive, or whose registration was revoked', () => {
      const db = copyOf(MIGRATED);
      sql(db, `UPDATE users SET status = 'INACTIVE' WHERE id = ${OPERATOR_USER}`);
      refused(db, issue('ci-1', 'a'.repeat(32)), /not registered to an active user/, OPERATOR);
      sql(db, `UPDATE users SET status = 'ACTIVE' WHERE id = ${OPERATOR_USER}; UPDATE lineage_operators SET "revokedAt" = now()`);
      refused(db, issue('ci-1', 'a'.repeat(32)), /not registered to an active user/, OPERATOR);
    });

    it.each<[string, string, RegExp]>([
      ['a validity beyond 72 hours', issue('ci-1', 'a'.repeat(32), RECONCILE, '73 hours'), /between 0 and 72 hours/],
      ['no validity', issue('ci-1', 'a'.repeat(32), RECONCILE, '0 hours'), /between 0 and 72 hours/],
      ['a malformed fingerprint', issue('ci-1', 'x'.repeat(32)), /23514/],
      ['an unknown scope', issue('ci-1', 'a'.repeat(32), 'ANYTHING'), /unknown scope/],
    ])('refuses an approval with %s', (_name, statement, reason) => {
      refused(copyOf(MIGRATED), statement, reason, OPERATOR);
    });

    it('lets neither the operator nor the application write approvals, the registry or history directly', () => {
      const db = copyOf(MIGRATED);
      approved(db);
      for (const who of [OPERATOR, PURGER, APP]) {
        for (const statement of [
          `INSERT INTO lineage_operators ("loginRole", "userId") VALUES ('forged', 2)`,
          `UPDATE lineage_reconciliation_approvals SET "consumedAt" = NULL`,
          'DELETE FROM lineage_reconciliation_approvals',
          'DELETE FROM design_review_decisions',
          'TRUNCATE task_assignment_events',
        ]) {
          refused(db, statement, /42501/, who);
        }
      }
    });

    it('verifies the boundary for an ordinary application role, and fails it for a superuser or an operator', () => {
      const check = (role: string) => runFile(MIGRATED, '05-verify-boundary.sql', [`app_role=${role}`]);
      expect(check(APP.user)).toMatchObject({ ok: true });
      expectRefused(check(ADMIN.user), /is a superuser/);
      expectRefused(check(OPERATOR.user), /is a member of lineage_migration_operator/);
      const db = copyOf(MIGRATED);
      sql(db, `GRANT DELETE ON design_review_decisions TO ${APP.user}`);
      expectRefused(runFile(db, '05-verify-boundary.sql', [`app_role=${APP.user}`]), /can write or erase design_review_decisions/);
    });
  });

  // --------------------------------------------------------------------------------------------- activation and the role boundary
  describe('activation needs a real role boundary', () => {
    /** The approval is valid, so only the boundary can refuse; and it is not spent by the refusal. */
    function refusedActivation(db: string, reason: RegExp): void {
      const print = approved(db);
      const before = contentHash(db);
      expectRefused(reconcile(db, 'ci-1', print), reason);
      expect(contentHash(db)).toBe(before);
      expect(count(db, 'lineage_reconciliation_approvals WHERE "consumedAt" IS NOT NULL')).toBe(0);
    }

    it.each<[string, string, RegExp]>([
      ['no restricted application role can write', `REVOKE ALL ON tasks FROM ${APP.user}`, /activation refused: no restricted application role/],
      ['the application owns a table', `ALTER TABLE task_comments OWNER TO ${APP.user}`, /activation refused: .* owns table .*task_comments/],
      ['the application can truncate', `GRANT TRUNCATE ON notifications TO ${APP.user}`, /may truncate, reference or add triggers to notifications/],
      ['the application can create objects', `GRANT CREATE ON SCHEMA public TO ${APP.user}`, /may create objects in schema public/],
      ['everyone can create objects', 'GRANT CREATE ON SCHEMA public TO PUBLIC', /may create objects in schema public/],
      ['the application can write approvals', `GRANT UPDATE ("consumedAt") ON lineage_reconciliation_approvals TO ${APP.user}`,
        /can write or erase lineage_reconciliation_approvals/],
      ['the application can issue approvals', `GRANT EXECUTE ON FUNCTION issue_lineage_approval(text, text, text, interval) TO ${APP.user}`,
        /privileged functions issue_lineage_approval/],
      ['the application can pass on its rights', `GRANT SELECT ON tasks TO ${APP.user} WITH GRANT OPTION`, /may pass on its rights on tasks/],
    ])('is refused when %s', (_name, change, reason) => {
      const db = copyOf(MIGRATED);
      sql(db, change);
      refusedActivation(db, reason);
    });

    it.each<[string, string, string, RegExp]>([
      ['may create databases', `ALTER ROLE ${APP.user} CREATEDB`, `ALTER ROLE ${APP.user} NOCREATEDB`, /may create databases/],
      ['may create roles', `ALTER ROLE ${APP.user} CREATEROLE`, `ALTER ROLE ${APP.user} NOCREATEROLE`, /may create roles/],
      ['is an operator', `GRANT lineage_migration_operator TO ${APP.user}`, `REVOKE lineage_migration_operator FROM ${APP.user}`,
        /is a member of lineage_migration_operator/],
      ['is a superuser', `ALTER ROLE ${APP.user} SUPERUSER`, `ALTER ROLE ${APP.user} NOSUPERUSER`, /no restricted application role/],
    ])('is refused when the application role %s', (_name, change, undo, reason) => {
      const db = copyOf(MIGRATED);
      sql('postgres', change);
      try {
        refusedActivation(db, reason);
      } finally {
        sql('postgres', undo);
      }
    });

    it('is refused while a superuser is connected, as a backend with DB_USER=postgres would be, and works after that', async () => {
      const db = copyOf(MIGRATED);
      const print = approved(db);
      const application = psqlAsync(db, ['-c', 'SELECT pg_sleep(8)'], ADMIN);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expectRefused(reconcile(db, 'ci-1', print), new RegExp(`activation refused: sessions of ${ADMIN.user} are connected`));
      expect(await application).toMatchObject({ ok: true });
      expect(reconcile(db, 'ci-1', print)).toMatchObject({ ok: true });
    });

    it('is refused when another login can also write the workflow, even a harmless-looking one', () => {
      const db = copyOf(MIGRATED);
      const writer = 'lineage_ci_second_writer';
      sql('postgres', `CREATE ROLE ${writer} LOGIN`);
      try {
        sql(db, `GRANT UPDATE ON task_deliverable_versions TO ${writer}`);
        refusedActivation(db, /several logins can write the workflow \(.*lineage_ci_second_writer/);
        sql(db, `REVOKE ALL ON task_deliverable_versions FROM ${writer}`);
      } finally {
        sql(db, `DROP OWNED BY ${writer}`);
        sql('postgres', `DROP ROLE ${writer}`);
      }
      expect(reconcile(db, 'ci-1', sql(db, 'SELECT fingerprint FROM lineage_reconciliation_approvals'))).toMatchObject({ ok: true });
    });

    it.each<[string, string]>([
      ['column-only UPDATE', 'GRANT UPDATE ("approvalStatus") ON task_deliverable_versions TO WRITER'],
      ['column-only INSERT', 'GRANT INSERT (title) ON tasks TO WRITER'],
      ['PUBLIC column UPDATE', 'GRANT UPDATE ("approvalStatus") ON task_deliverable_versions TO PUBLIC'],
      ['PUBLIC column INSERT', 'GRANT INSERT (title) ON tasks TO PUBLIC'],
      ['inherited column UPDATE from a NOLOGIN role',
        'GRANT UPDATE ("approvalStatus") ON task_deliverable_versions TO WRITER_GROUP; GRANT WRITER_GROUP TO WRITER WITH INHERIT TRUE, SET FALSE'],
      ['column INSERT reachable only by SET ROLE',
        'GRANT INSERT (title) ON tasks TO WRITER_GROUP; GRANT WRITER_GROUP TO WRITER WITH INHERIT FALSE, SET TRUE'],
      ['ownership reachable only by SET ROLE, even after revoking its own grants',
        'ALTER TABLE task_deliverable_versions OWNER TO WRITER_GROUP; REVOKE ALL ON task_deliverable_versions FROM WRITER_GROUP; GRANT WRITER_GROUP TO WRITER WITH INHERIT FALSE, SET TRUE'],
      ['a callable SECURITY DEFINER writer',
        `CREATE FUNCTION public.extra_writer() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
           AS 'UPDATE public.task_deliverable_versions SET "updatedAt" = "updatedAt"';
         REVOKE ALL ON FUNCTION public.extra_writer() FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.extra_writer() TO WRITER`],
      ['a SECURITY DEFINER writer callable through PUBLIC',
        `CREATE FUNCTION public.extra_writer() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
           AS 'UPDATE public.task_deliverable_versions SET "updatedAt" = "updatedAt"'`],
      ['an unregistered operator with inherited column writes', 'GRANT lineage_migration_operator TO WRITER WITH INHERIT TRUE, SET FALSE'],
    ])('refuses an additional effective writer: %s', (_name, setup) => {
      const db = copyOf(MIGRATED);
      const writer = `lineage_ci_column_writer_${run}`;
      const group = `lineage_ci_column_group_${run}`;
      sql('postgres', `CREATE ROLE ${writer} LOGIN NOINHERIT; CREATE ROLE ${group} NOLOGIN`);
      try {
        sql(db, setup.replace(/WRITER_GROUP/g, group).replace(/WRITER/g, writer));
        // This is an authorization test, not a session test: the extra login is not connected during activation.
        refusedActivation(db, new RegExp(`several logins can write the workflow \\(.*${writer}`));
      } finally {
        // The ownership scenario must restore the table first: DROP OWNED would otherwise try to drop protected history.
        sql(db, `ALTER TABLE task_deliverable_versions OWNER TO ${ADMIN.user}`);
        sql(db, `DROP OWNED BY ${writer}, ${group}`);
        sql('postgres', `DROP ROLE ${writer}; DROP ROLE ${group}`);
      }
    });

    it('does not count a NOLOGIN privilege holder when a login can neither inherit it nor SET ROLE to it', () => {
      const db = copyOf(MIGRATED);
      const reader = `lineage_ci_nonwriter_${run}`;
      const group = `lineage_ci_unreachable_${run}`;
      sql('postgres', `CREATE ROLE ${reader} LOGIN; CREATE ROLE ${group} NOLOGIN`);
      try {
        sql(db, `GRANT UPDATE ("approvalStatus") ON task_deliverable_versions TO ${group};
                 GRANT ${group} TO ${reader} WITH INHERIT FALSE, SET FALSE`);
        expect(sql(db, `SELECT has_any_column_privilege('${reader}', 'task_deliverable_versions', 'UPDATE')`)).toBe('f');
        expect(sql(db, `SELECT pg_has_role('${reader}', '${group}', 'SET')`)).toBe('f');
        expect(reconcile(db, 'ci-1', approved(db))).toMatchObject({ ok: true });
      } finally {
        sql(db, `DROP OWNED BY ${reader}, ${group}`);
        sql('postgres', `DROP ROLE ${reader}; DROP ROLE ${group}`);
      }
    });

    it('ignores the sessions of other databases, and ends nobody', async () => {
      const db = copyOf(MIGRATED);
      const print = approved(db);
      const elsewhere = psqlAsync('postgres', ['-c', `SELECT pg_sleep(5); SELECT 'still here'`], ADMIN);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(reconcile(db, 'ci-1', print)).toMatchObject({ ok: true });
      expect(await elsewhere).toMatchObject({ ok: true, out: expect.stringContaining('still here') });
    });

    it('is not disturbed by the connections of the restricted application', async () => {
      const db = copyOf(MIGRATED);
      const print = approved(db);
      const application = psqlAsync(db, ['-c', 'SELECT pg_sleep(4)'], APP);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(reconcile(db, 'ci-1', print)).toMatchObject({ ok: true });
      await application;
    });

    it.each<[string, string]>([
      ['change another field of a task', `UPDATE tasks SET title = 'x'`],
      ['delete a task', 'DELETE FROM tasks'],
      ['change a design', `UPDATE task_deliverables SET name = 'x'`],
      ['rewrite a version', `UPDATE task_deliverable_versions SET "uploadedBy" = 2`],
      ['read accounts', 'SELECT * FROM users'],
      ['purge a tenant', `SELECT lineage_purge_organization('${ORG}', 'x')`],
      ['alter a table', 'ALTER TABLE tasks DISABLE TRIGGER ALL'],
      ['remove the schema guard', 'DROP EVENT TRIGGER lineage_guard_schema'],
      ['become the administrator', `SET ROLE ${ADMIN.user}`],
    ])('leaves the migration operator unable to %s', (_name, statement) => {
      refused(MIGRATED, statement, /42501/, OPERATOR);
    });
  });

  // ---------------------------------------------------------------------------------------------------------- reconciliation
  describe('reconciliation', () => {
    it('moves the whole lineage to its canonical state and preserves everything else', () => {
      const db = copyOf(MIGRATED);
      const untouched: Array<[string, string?]> = [
        ['task_deliverables'],
        ['task_deliverable_versions'],
        ['design_revision_subtasks'],
        ['task_members'],
        ['notifications'],
        ['projects'],
        ['tasks', `id = '${PARENT}'`],
        ['task_integrations', `id = '${LEGACY}'`],
        ['task_activity_logs', `details->>'lineageLinkId' IS NULL`],
        ['task_assignment_events'],
      ];
      const snapshot = () => untouched.map(([table, where]) => tableHash(db, table, where));
      const before = snapshot();
      const dangling = sql(db, `SELECT md5(string_agg(to_jsonb(i)::text, ',' ORDER BY id)) FROM task_integrations i WHERE id <> '${LEGACY}'`);
      const taskFacts = () =>
        sql(
          db,
          `SELECT md5(string_agg((to_jsonb(t) - ARRAY['statusId','updatedBy','updatedAt','deletedAt','deletedBy'])::text, ',' ORDER BY id)) FROM tasks t`,
        );
      const factsBefore = taskFacts();
      const logs = count(db, 'task_activity_logs');

      const print = approved(db);
      expect(reconcile(db, 'ci-1', print)).toMatchObject({ ok: true });

      // Nothing that existed was rewritten, and no task, design or version was added.
      expect(snapshot()).toEqual(before);
      expect(taskFacts()).toBe(factsBefore);
      // The five dangling rows are kept verbatim outside the operational table.
      expect(sql(db, `SELECT COUNT(*) || ':' || md5(string_agg("originalRow"::text, ',' ORDER BY id)) FROM task_integration_quarantine`)).toBe(`5:${dangling}`);
      expect(count(db, 'task_integrations')).toBe(2);
      expect(
        sql(db, `SELECT "parentTaskId" || ':' || "subtaskId" || ':' || "canonicalDeliverableId" || ':' || "sourceVersionId" || ':' || "integratedBy"
                   FROM task_integrations WHERE "referenceKind" = 'CANONICAL'`),
      ).toBe(`${PARENT}:${ORIGIN}:${DESIGN}:${V1}:3`);
      // Two independent decisions at their original times, traced to their source rows.
      expect(
        sql(db, `SELECT string_agg(concat_ws('|', "stageKey", decision, "decidedBy", "reviewTaskId", "versionId", "legacyVersionId", provenance,
                          to_char("decidedAt" AT TIME ZONE 'UTC', 'HH24:MI:SS.MS')), ';' ORDER BY "decidedAt") FROM design_review_decisions`),
      ).toBe(
        `manager|APPROVED|3|${ORIGIN}|${V1}|${V1}|LEGACY_VERSION_FIELDS|11:40:34.233;` +
          `owner|CHANGES_REQUESTED|2|${PARENT}|${V1}|${COPY_V1}|LEGACY_COPY_VERSION_FIELDS|11:41:16.110`,
      );
      expect(
        sql(db, `SELECT concat_ws('|', r."roundNumber", r.status, r."originTaskId", r."deliverableId", r."openedBy", r.provenance, r."openedAt" = d."decidedAt")
                   FROM design_revision_rounds r JOIN design_review_decisions d ON d.id = r."openedByDecisionId" AND d."stageKey" = 'owner'`),
      ).toBe(`1|OPEN|${ORIGIN}|${DESIGN}|2|LEGACY_IMPORT|t`);
      expect(
        sql(db, `SELECT concat_ws('|', status, "approvalRef", "reviewedBy", evidence->>'manifestFingerprint', evidence->'parentSubmission'->>'employeeAttempt')
                   FROM design_lineage_links`),
      ).toBe(`ACTIVATED|ci-1|${OPERATOR_USER}|${print}|false`);
      // The original subtask awaits its own assignee; the two unnecessary ones are retired, not erased.
      expect(sql(db, `SELECT concat_ws('|', "statusId", "assigneeId", "assignedBy", deadline, progress) FROM tasks WHERE id = '${ORIGIN}'`))
        .toBe(`${REVISION_REQUIRED}|7|3|2026-12-15|50`);
      expect(sql(db, `SELECT string_agg(id || ':' || "deletedBy", ',' ORDER BY id) FROM tasks WHERE "deletedAt" IS NOT NULL`))
        .toBe(`${SUB_A}:${OPERATOR_USER},${SUB_B}:${OPERATOR_USER}`);
      // One activity row per task whose state changed.
      expect(count(db, 'task_activity_logs')).toBe(logs + 3);
      expect(count(db, `task_activity_logs WHERE details->>'approvalRef' = 'ci-1' AND "userId" = ${OPERATOR_USER}`)).toBe(3);
      // The approval is spent on this link, and the keys that prevent new dangling rows are in force.
      expect(
        sql(db, `SELECT a."consumedByLogin" || ':' || (a."consumedFor" = l.id::text) FROM lineage_reconciliation_approvals a, design_lineage_links l`),
      ).toBe(`${OPERATOR.user}:true`);
      expect(
        count(db, `pg_constraint WHERE conrelid = 'task_integrations'::regclass AND contype = 'f' AND convalidated`),
      ).toBe(5);
    });

    const replica = (statement: string) => `SET session_replication_role = replica; ${statement}`;
    const extraDesign = '00000000-0000-4000-8000-0000000000f1';

    // The approval is issued AFTER the change, so the fingerprint matches and the specific rule has to refuse.
    it.each<[string, string, RegExp]>([
      ['a dangling row whose parent exists', `UPDATE task_integrations SET "parentTaskId" = '${PARENT}' WHERE id = '${DANGLING[0]}'`, /4 fully dangling/],
      ['a dangling row whose version exists', `UPDATE task_integrations SET "sourceVersionId" = '${V1}' WHERE id = '${DANGLING[1]}'`, /4 fully dangling/],
      ['a seventh integration', clone('task_integrations', DANGLING[0], { id: V2, sourceVersionId: V2 }), /7 integrations/],
      ['another file behind the copied version', `UPDATE task_deliverable_versions SET "storageKey" = 'other' WHERE id = '${COPY_V1}'`, /copied version/],
      ['another decision on the original version', `UPDATE task_deliverable_versions SET "decidedBy" = 2 WHERE id = '${V1}'`, /copied version/],
      ['a new version of the original design', clone('task_deliverable_versions', V1, { id: V2, versionNumber: 2 }), /copied version/],
      ['a withdrawn copy', `UPDATE task_deliverables SET "withdrawnAt" = now() WHERE id = '${COPY}'`, /copied version/],
      ['another assignee on the original subtask', `UPDATE tasks SET "assigneeId" = 3 WHERE id = '${ORIGIN}'`, /verified assignee/],
      ['progress on an unnecessary subtask', `UPDATE tasks SET progress = 5 WHERE id = '${SUB_A}'`, /not both Pending/],
      ['another status on an unnecessary subtask',
        `UPDATE tasks SET "statusId" = (SELECT "statusId" FROM tasks WHERE id = '${PARENT}') WHERE id = '${SUB_B}'`, /not both Pending/],
      ['another assignee on an unnecessary subtask', `UPDATE tasks SET "assigneeId" = 2 WHERE id = '${SUB_B}'`, /not both Pending/],
      ['a design on an unnecessary subtask', clone('task_deliverables', DESIGN, { id: extraDesign, taskId: SUB_A }), /task_deliverables.taskId/],
      ['a comment on an unnecessary subtask',
        `INSERT INTO task_comments (id, "organizationId", "taskId", "userId", comment, "createdAt", "updatedAt")
         VALUES (gen_random_uuid(), '${ORG}', '${SUB_A}', 3, 'New', now(), now())`, /task_comments.taskId/],
      ['an attachment on an unnecessary subtask',
        `INSERT INTO task_attachments (id, "organizationId", "taskId", "originalName", "uploadedBy", "createdAt", "updatedAt")
         VALUES (gen_random_uuid(), '${ORG}', '${SUB_B}', 'a.png', 7, now(), now())`, /task_attachments.taskId/],
      ['a subtask under an unnecessary subtask', clone('tasks', SUB_A, { id: V2, parentTaskId: SUB_B }), /tasks.parentTaskId/],
      ['a second notification', clone('notifications', NOTICE, { id: V2 }), /notifications.taskId/],
      ['a mention in free text elsewhere', `UPDATE projects SET description = 'see ${LINK_A}' WHERE id = '${PROJECT}'`, /projects.description/],
      ['a deleted project', `UPDATE projects SET "deletedAt" = now() WHERE id = '${PROJECT}'`, /project is not active/],
      ['an archived project', `UPDATE projects SET "archivedAt" = now() WHERE id = '${PROJECT}'`, /project is not active/],
      ['a completed parent task',
        `UPDATE tasks SET "statusId" = (SELECT id FROM task_statuses WHERE "organizationId" = '${ORG}' AND "isCompleted") WHERE id = '${PARENT}'`,
        /parent task is not active/],
      ['a deleted parent task', `UPDATE tasks SET "deletedAt" = now(), "deletedBy" = 2 WHERE id = '${PARENT}'`, /parent task is not active/],
      ['a renamed target status', `UPDATE task_statuses SET name = 'Revise' WHERE id = '${REVISION_REQUIRED}'`, /Revision Required status/],
    ])('refuses when there is %s, and changes nothing', (_name, change, reason) => {
      const db = copyOf(MIGRATED);
      sql(db, replica(change));
      const print = approved(db);
      const before = contentHash(db);
      expectRefused(reconcile(db, 'ci-1', print), reason);
      expect(contentHash(db)).toBe(before);
    });

    it.each<[string, string]>([
      ['the feedback on the original version', `UPDATE task_deliverable_versions SET "decisionComment" = 'Edited' WHERE id = '${V1}'`],
      ['the deadline of the original subtask', `UPDATE tasks SET deadline = '2027-01-01' WHERE id = '${ORIGIN}'`],
      ['the metadata of a dangling row', `UPDATE task_integrations SET "integratedBy" = 2 WHERE id = '${DANGLING[2]}'`],
      ['a revision link', `UPDATE design_revision_subtasks SET "createdBy" = 3 WHERE id = '${LINK_B}'`],
    ])('refuses when %s changes after the approval', (_name, change) => {
      const db = copyOf(MIGRATED);
      const print = approved(db);
      sql(db, replica(change));
      const before = contentHash(db);
      expectRefused(reconcile(db, 'ci-1', print), /fingerprint differs/);
      expect(contentHash(db)).toBe(before);
    });

    it('refuses without an approval, with an expired one, with one for another state, and with one for another purpose', () => {
      const db = copyOf(MIGRATED);
      const print = fingerprint(db);
      expectRefused(reconcile(db, 'none', print), /no such approval/);
      sql(db, issue('other-state', 'a'.repeat(32)), OPERATOR);
      expectRefused(reconcile(db, 'other-state', print), /reviewed fingerprint does not match/);
      sql(db, issue('purge-only', print, PURGE), PURGER);
      expectRefused(reconcile(db, 'purge-only', print), /scope does not match/);
      sql(db, issue('expired', print), OPERATOR);
      sql(db, replica(`UPDATE lineage_reconciliation_approvals SET "issuedAt" = now() - interval '2 hours', "expiresAt" = now() - interval '1 hour'
                        WHERE "approvalRef" = 'expired'`));
      expectRefused(reconcile(db, 'expired', print), /expired/);
      expect(count(db, 'lineage_reconciliation_approvals WHERE "consumedAt" IS NOT NULL')).toBe(0);
      expect(count(db, 'design_lineage_links')).toBe(0);
    });

    it.each<[string, Login]>([['the application role', APP], ['an unregistered operator', UNREGISTERED], ['a shared superuser login', ADMIN]])(
      'refuses to run for %s, even with a valid approval',
      (_name, who) => {
        const db = copyOf(MIGRATED);
        const print = approved(db);
        const before = contentHash(db);
        expectRefused(reconcile(db, 'ci-1', print, who), /42501|operator refused/);
        expect(contentHash(db)).toBe(before);
      },
    );

    it('cannot run twice, and an approval cannot be used twice', () => {
      const db = reconciled();
      const before = contentHash(db);
      const print = sql(db, 'SELECT fingerprint FROM lineage_reconciliation_approvals');
      expectRefused(reconcile(db, 'ci-1', print), /fingerprint differs/);
      refused(db, `SELECT consume_lineage_approval('ci-1', '${RECONCILE}', '${print}', 'again')`, /already consumed/, OPERATOR);
      expect(contentHash(db)).toBe(before);
    });

    it.each<[string, string]>([
      ['quarantine', 'BEFORE INSERT ON task_integration_quarantine'],
      ['removal of the dangling rows', 'BEFORE DELETE ON task_integrations'],
      ['the canonical reference', 'BEFORE INSERT ON task_integrations'],
      ['decision import', 'BEFORE INSERT ON design_review_decisions'],
      ['opening the round', 'BEFORE INSERT ON design_revision_rounds'],
      ['activation', 'BEFORE INSERT ON design_lineage_links'],
      ['retiring the subtasks', 'BEFORE UPDATE OF "deletedAt" ON tasks'],
      ['the activity rows', 'BEFORE INSERT ON task_activity_logs'],
    ])('leaves nothing behind when %s fails', (_name, when) => {
      const db = copyOf(MIGRATED);
      const print = approved(db);
      sql(
        db,
        `CREATE FUNCTION ci_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$;
         CREATE TRIGGER aaa_ci_fail ${when} FOR EACH ROW EXECUTE FUNCTION ci_fail()`,
      );
      const before = contentHash(db);
      expectRefused(reconcile(db, 'ci-1', print), /injected failure/);
      expect(contentHash(db)).toBe(before);
      // The same approval still works once the cause is gone.
      sql(db, 'DROP FUNCTION ci_fail() CASCADE');
      expect(reconcile(db, 'ci-1', print)).toMatchObject({ ok: true });
    });

    const newComment = `INSERT INTO task_comments (id, "organizationId", "taskId", "userId", comment, "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), '${ORG}', '${SUB_A}', 3, 'Concurrent', now(), now())`;

    it('refuses while another session is adding a dependency, and then refuses because of it', async () => {
      const db = copyOf(MIGRATED);
      const print = approved(db);
      const writer = psqlAsync(db, ['-c', `BEGIN; ${newComment}; SELECT pg_sleep(9); COMMIT`], APP);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      expectRefused(reconcile(db, 'ci-1', print), /55P03/);
      expect(await writer).toMatchObject({ ok: true });
      expectRefused(reconcile(db, 'ci-1', print), /task_comments.taskId/);
      expect(count(db, 'design_lineage_links')).toBe(0);
    });

    it('blocks a new dependency for as long as the reconciliation holds its locks', async () => {
      const db = copyOf(MIGRATED);
      const holder = psqlAsync(db, ['-c', 'BEGIN; SELECT lineage_freeze_writes(); SELECT pg_sleep(6); COMMIT'], OPERATOR);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      refused(db, `SET lock_timeout = '1s'; ${newComment}`, /55P03/, APP);
      expect(count(db, 'tasks')).toBe(4); // reading is not blocked
      expect(await holder).toMatchObject({ ok: true });
    });

    it('lets exactly one of two simultaneous runs succeed', async () => {
      const db = copyOf(MIGRATED);
      const print = approved(db);
      const file = ['-v', 'approval_ref=ci-1', '-v', `manifest_fingerprint=${print}`, '-f', path.join(MIGRATION_DIR, '02-reconcile.sql')];
      const results = await Promise.all([psqlAsync(db, file, OPERATOR), psqlAsync(db, file, OPERATOR)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(count(db, 'design_lineage_links')).toBe(1);
      expect(count(db, 'design_revision_rounds')).toBe(1);
    });
  });

  // -------------------------------------------------------------------------------------- the deployed backend on this schema
  describe('the deployed backend (unchanged services, ordinary database role)', () => {
    const changedByStart = async (db: string, prepare?: () => Promise<void>) => {
      const before = schemaObjects(db);
      expect(await startBackend(db, prepare)).toBe('ok');
      const after = schemaObjects(db);
      return { added: after.filter((o) => !before.includes(o)), removed: before.filter((o) => !after.includes(o)) };
    };

    it('on startup, adds to the schema only what it adds without the migration, once its models declare the new columns', async () => {
      const migrated = copyOf(MIGRATED);
      const [content, lineage] = [contentHash(migrated), lineageObjects(migrated)];
      expect(await changedByStart(migrated, declareNewColumns)).toEqual(await changedByStart(copyOf(BASE)));
      expect(contentHash(migrated)).toBe(content);
      expect(lineageObjects(migrated)).toBe(lineage);
    });

    it('cannot start on the migrated schema while its models lack the columns, and loses nothing by trying', async () => {
      const db = copyOf(MIGRATED);
      const [content, lineage] = [contentHash(db), lineageObjects(db)];
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await asTableOwner(db, async () => {
          const sequelize = (await import('../config/database')).default;
          return sequelize.sync().then(() => 'started', (error: Error) => error.message);
        })).toMatch(/schema guard: refused to drop table (column|constraint) .*older than the database schema/);
      }
      expect(contentHash(db)).toBe(content);
      expect(lineageObjects(db)).toBe(lineage);
      // The rules still work, and so does a compatible backend.
      refused(db, `UPDATE tasks SET "deletedAt" = now() WHERE id = '${SUB_A}'`, /23514/);
      expect(await startBackend(db, declareNewColumns)).toBe('ok');
      expect(reconcile(db, 'ci-1', approved(db))).toMatchObject({ ok: true });
    });

    it('would silently drop the new columns at startup if the schema guard were missing', async () => {
      const db = copyOf(MIGRATED);
      sql(db, 'DROP EVENT TRIGGER lineage_guard_schema');
      expect(await startBackend(db)).toBe('ok');
      expect(
        count(db, `information_schema.columns WHERE table_schema = 'public' AND (table_name, column_name) IN
          (('tasks','deletedAt'), ('tasks','deletedBy'), ('task_integrations','referenceKind'), ('task_integrations','canonicalDeliverableId'))`),
      ).toBe(0);
    });

    it('starts with only the keys of part A in place, so they can be built before the backend is stopped', async () => {
      const db = copyOf(BASE);
      mustRun(db, 'parts/a-keys.sql');
      expect(await changedByStart(db)).toEqual(await changedByStart(copyOf(BASE)));
      applyStructure(db);
      expect(count(db, 'pg_index WHERE NOT indisvalid')).toBe(0);
    });

    it('starts again after a structural rollback, as it does today', async () => {
      const db = copyOf(MIGRATED);
      mustRun(db, '03-rollback-structure.sql');
      expect(await changedByStart(db)).toEqual(await changedByStart(copyOf(BASE)));
    });

    it('can be rolled back after a compatible backend has started, and the old backend then starts again', async () => {
      const db = copyOf(MIGRATED);
      expect(await startBackend(db, declareNewColumns)).toBe('ok');
      mustRun(db, '03-rollback-structure.sql');
      expect(lineageObjects(db)).toBe(lineageObjects(BASE));
      expect(await startBackend(db)).toBe('ok');
    });

    it('after activation, a compatible backend starts repeatedly without touching the lineage, its data or its rules', async () => {
      const db = reconciled();
      const [content, lineage] = [contentHash(db), lineageObjects(db)];
      for (let start = 0; start < 2; start++) {
        expect(await startBackend(db, declareNewColumns)).toBe('ok');
        expect(contentHash(db)).toBe(content);
        expect(lineageObjects(db)).toBe(lineage);
      }
      refused(db, 'DELETE FROM design_review_decisions', /history is kept/);
      refused(db, `DELETE FROM tasks WHERE id = '${PARENT}'`, /23503/, APP);
      refused(db, `SELECT issue_lineage_approval('x-1', '${RECONCILE}', '${'a'.repeat(32)}', interval '1 hour')`, /42501/, APP);
      refused(db, `UPDATE task_integrations SET "canonicalDeliverableId" = NULL WHERE "referenceKind" = 'CANONICAL'`, /23514/);
      refused(db, `UPDATE task_integrations SET "canonicalDeliverableId" = NULL WHERE "referenceKind" = 'CANONICAL'`, /42501/, APP);
    });

    it('after activation, a backend that lacks the columns still cannot start or lose anything', async () => {
      const db = reconciled();
      const [content, lineage] = [contentHash(db), lineageObjects(db)];
      expect(await startBackend(db)).toBe('P0001'); // the schema guard
      expect(contentHash(db)).toBe(content);
      expect(lineageObjects(db)).toBe(lineage);
    });

    it.each<[string, string]>([
      ['a new column', 'ALTER TABLE task_integrations DROP COLUMN "referenceKind" CASCADE'],
      ['a new constraint', 'ALTER TABLE task_integrations DROP CONSTRAINT task_integrations_reference_shape'],
      ['a rule on tasks', 'DROP TRIGGER lineage_check_task_scope ON tasks'],
      ['a history trigger', 'DROP TRIGGER lineage_protect_rows ON design_review_decisions'],
      ['a history table', 'DROP TABLE task_assignment_events'],
    ])('the schema guard refuses to drop %s, even for a superuser', (_name, statement) => {
      const db = copyOf(MIGRATED);
      const before = lineageObjects(db);
      refused(db, statement, /schema guard: refused/);
      expect(lineageObjects(db)).toBe(before);
      sql(db, 'CREATE TABLE unrelated (id int); ALTER TABLE unrelated ADD COLUMN x int; ALTER TABLE unrelated DROP COLUMN x; DROP TABLE unrelated');
    });

    it('lets two sessions change a parent and its subtasks at once without ever separating them', async () => {
      const db = copyOf(MIGRATED);
      sql(db, clone('projects', PROJECT, { id: PROJECT_B, projectCode: 'PRJ-OTHER' }));
      sql(db, clone('tasks', PARENT, { id: V2 })); // a parent without subtasks, in the first project
      const addSubtask = `BEGIN; ${clone('tasks', SUB_A, { id: TASK_B, parentTaskId: V2 })} SELECT pg_sleep(3); COMMIT`;
      const moveParent = `BEGIN; UPDATE tasks SET "projectId" = '${PROJECT_B}' WHERE id = '${V2}'; SELECT pg_sleep(4); COMMIT`;
      const results = await Promise.all([psqlAsync(db, ['-c', addSubtask], APP), psqlAsync(db, ['-c', moveParent], APP)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.find((r) => !r.ok)?.err).toMatch(/23503/);
      expect(count(db, 'tasks c JOIN tasks p ON p.id = c."parentTaskId" WHERE c."projectId" <> p."projectId"')).toBe(0);
    });

    it('before activation, deletes a task with an integrated design exactly as it does today', async () => {
      const today = copyOf(BASE);
      const migrated = copyOf(MIGRATED);
      const control = await oldDeleteTask(today, PARENT);
      expect(control).toBe('ok');
      expect(await oldDeleteTask(migrated, PARENT)).toBe(control);
      expect(count(migrated, 'tasks')).toBe(count(today, 'tasks'));
      // Root cause of the five production rows: this path leaves the integration behind, with nothing it refers to.
      expect(count(today, `task_integrations WHERE id = '${LEGACY}'`)).toBe(1);
    });

    it('before activation, purges an organisation exactly as it does today', async () => {
      const control = await oldPurgeOrganization(copyOf(BASE));
      const db = copyOf(MIGRATED);
      expect(await oldPurgeOrganization(db)).toBe(control);
      expect(control).toBe('ok');
      expect(count(db, `tasks WHERE "organizationId" = '${ORG}'`)).toBe(0);
    });

    it('after activation, is refused when it hard-deletes a task that carries lineage, and nothing is lost', async () => {
      const db = reconciled();
      const before = contentHash(db);
      expect(await oldDeleteTask(db, PARENT)).toBe('23503');
      expect(await oldDeleteTask(db, ORIGIN)).toBe('23503');
      expect(contentHash(db)).toBe(before);
    });

    it('after activation, still deletes a task that has no history', async () => {
      const db = reconciled();
      sql(db, clone('tasks', PARENT, { id: V2 }));
      expect(await oldDeleteTask(db, V2)).toBe('ok');
      expect(count(db, `tasks WHERE id = '${V2}'`)).toBe(0);
    });

    it('after activation, keeps decisions, rounds and the subtask when a contributor or reviewer account is removed', async () => {
      for (const user of [7, 3]) {
        const db = reconciled();
        const history = () => ['design_review_decisions', 'design_revision_rounds', 'design_lineage_links'].map((t) => tableHash(db, t));
        const before = history();
        expect(await oldPurgeUser(db, user)).toBe('ok');
        expect(history()).toEqual(before);
        expect(count(db, 'tasks')).toBe(4);
      }
    });

    it.each<[string, string]>([
      ['a task status in use', `DELETE FROM task_statuses WHERE id = '${REVISION_REQUIRED}'`],
      ['the canonical design', `DELETE FROM task_deliverables WHERE id = '${DESIGN}'`],
      ['the canonical version', `DELETE FROM task_deliverable_versions WHERE id = '${V1}'`],
      ['the legacy copy', `DELETE FROM task_deliverables WHERE id = '${COPY}'`],
      ['the legacy integration record', `DELETE FROM task_integrations WHERE id = '${LEGACY}'`],
      ['the project row', `DELETE FROM projects WHERE id = '${PROJECT}'`],
    ])('after activation, no cascade from deleting %s reaches the history', (_name, statement) => {
      const db = reconciled();
      const before = contentHash(db);
      refused(db, statement, /23503/); // even for the administrator
      expect(contentHash(db)).toBe(before);
    });
  });

  // ------------------------------------------------------------------------------------------------------------------- purge
  describe('authorised permanent purge', () => {
    const purge = (ref: string) => `SELECT lineage_purge_organization('${ORG}', '${ref}')`;
    const orgPrint = crypto.createHash('md5').update(ORG).digest('hex');

    it('needs a purge operator and an approval for that organisation', () => {
      const db = reconciled();
      const before = contentHash(db);
      refused(db, purge('p-1'), /42501/, APP);
      refused(db, purge('p-1'), /42501/, OPERATOR);
      refused(db, purge('p-1'), /no such approval/, PURGER);
      refused(db, purge('p-1'), /superuser login/);
      expect(contentHash(db)).toBe(before);
      sql(db, issue('p-other', crypto.createHash('md5').update(ORG_B).digest('hex'), PURGE), PURGER);
      refused(db, purge('p-other'), /reviewed fingerprint does not match/, PURGER);
      expect(count(db, 'design_review_decisions')).toBe(2);
    });

    it('unblocks the existing organisation purge, which is otherwise refused whole', async () => {
      const db = reconciled();
      expect(await oldPurgeOrganization(db)).toBe('23503');
      expect(count(db, `tasks WHERE "organizationId" = '${ORG}'`)).toBe(4);
      sql(db, issue('p-1', orgPrint, PURGE), PURGER);
      sql(db, purge('p-1'), PURGER);
      for (const table of ['design_review_decisions', 'design_revision_rounds', 'design_lineage_links', 'task_integration_quarantine', 'task_integrations']) {
        expect(count(db, table)).toBe(0);
      }
      expect(count(db, 'tasks')).toBe(4);
      expect(await oldPurgeOrganization(db)).toBe('ok');
      expect(count(db, `organization_settings WHERE id = '${ORG}'`)).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------- rollback
  describe('structural rollback', () => {
    it('restores the exact previous schema and content while the migration is unused', () => {
      const db = copyOf(MIGRATED);
      mustRun(db, '03-rollback-structure.sql');
      expect(schemaDump(db)).toBe(schemaDump(BASE));
      expect(contentHash(db)).toBe(contentHash(BASE));
      applyStructure(db); // and it can be applied again
    });

    it('keeps an equivalent index that existed before the migration', () => {
      const db = copyOf(BASE);
      sql(db, 'CREATE UNIQUE INDEX already_there ON tasks ("organizationId", id)');
      const before = schemaDump(db);
      applyStructure(db);
      mustRun(db, '03-rollback-structure.sql');
      expect(schemaDump(db)).toBe(before);
    });

    it.each<[string, () => string]>([
      ['an approval exists', () => {
        const db = copyOf(MIGRATED);
        approved(db);
        return db;
      }],
      ['the reconciliation has run', () => reconciled()],
      ['a task was soft-deleted', () => {
        const db = copyOf(MIGRATED);
        sql(db, `UPDATE tasks SET "deletedAt" = now(), "deletedBy" = 2 WHERE id = '${SUB_A}'`);
        return db;
      }],
      ['an assignment event was recorded', () => {
        const db = copyOf(MIGRATED);
        sql(db, `INSERT INTO task_assignment_events ("organizationId", "taskId", "eventType", "previousAssigneeId", "newAssigneeId", "actorId", source)
                 VALUES ('${ORG}', '${ORIGIN}', 'REASSIGNED', 3, 7, 2, 'LIVE')`);
        return db;
      }],
    ])('refuses, and removes nothing, once %s', (_name, prepare) => {
      const db = prepare();
      const before = [contentHash(db), schemaDump(db)];
      expectRefused(runFile(db, '03-rollback-structure.sql'), /rollback refused/);
      expect([contentHash(db), schemaDump(db)]).toEqual(before);
    });
  });
});
