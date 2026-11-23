import crypto from 'crypto';
import { QueryTypes, Sequelize } from 'sequelize';
import {
  DisposableDatabase,
  applyMigration,
  assertApplicationTargetsDisposable,
  assertExternalConfigurationAbsent,
  bindApplicationEnvironment,
  blockOutboundNetwork,
  createDisposableDatabase,
  dropDisposableDatabase,
  openSqlConnection,
  requireSql,
  resetNewTables,
  wipeSyntheticData,
} from './helpers/verification-database';
import { isVerificationRequested } from './helpers/verification-guard';

// Email is blocked at the module level. email.service reads its configuration when it is imported, so these mocks must
// exist before anything imports it. The harness also scrubs the email variables from the environment.
jest.mock('nodemailer', () => {
  const blocked = () => ({ sendMail: () => Promise.reject(new Error('Email is blocked by the verification harness.')) });
  return { __esModule: true, default: { createTransport: blocked }, createTransport: blocked };
});
jest.mock('resend', () => ({
  Resend: class {
    emails = { send: () => Promise.reject(new Error('Email is blocked by the verification harness.')) };
  },
}));

// UNTESTED. Verifies the REAL organization purge (services/deletion.service.ts: purgeOrganization and purgeDueDeletions)
// against a DISPOSABLE PostgreSQL database that the harness creates itself. It is skipped unless
// FLOWTRIUM_DB_VERIFICATION=1 and every guard in helpers/verification-guard.ts is satisfied. Synthetic data only. No .env
// file is loaded, no application startup module (app.ts, jobs) is imported, outbound fetch is blocked, and the email
// transports are mocked.
//
// What it does NOT show: purge behavior on production data volumes, or on tables this schema does not contain (the
// disposable schema is whatever sync() creates from the registered models).

const verification = isVerificationRequested() ? describe : describe.skip;

verification('organization purge on a disposable PostgreSQL database (real purge path)', () => {
  jest.setTimeout(120000);

  let ctx: DisposableDatabase | undefined;
  let app: Sequelize | undefined;
  let restoreEnv: (() => void) | undefined;
  let restoreNetwork: (() => void) | undefined;

  let deletion: typeof import('../services/deletion.service');
  let adminModule: typeof import('../services/admin.service');
  let OrganizationSetting: typeof import('../models/organization.model').OrganizationSetting;
  let User: typeof import('../models/user.model').User;
  let Role: typeof import('../models/role.model').Role;

  const sql = (): Sequelize => requireSql(ctx as DisposableDatabase);

  async function select<T extends object>(text: string, replacements: Record<string, unknown> = {}): Promise<T[]> {
    return sql().query<T>(text, { type: QueryTypes.SELECT, replacements });
  }

  async function run(text: string, replacements: Record<string, unknown> = {}): Promise<void> {
    await sql().query(text, { type: QueryTypes.RAW, replacements });
  }

  async function count(text: string, replacements: Record<string, unknown> = {}): Promise<number> {
    const rows = await select<{ n: string }>(text, replacements);
    return Number(rows[0]?.n);
  }

  async function present(table: string): Promise<boolean> {
    const rows = await select<{ regclass: string | null }>('SELECT to_regclass(:name) AS "regclass"', { name: `public.${table}` });
    return rows[0]?.regclass != null;
  }

  interface Fixture {
    id: string;
    name: string;
    userId: number;
  }

  /** A synthetic organization that is already past its deletion grace period, with one synthetic Owner. */
  async function makeOrganization(label: string): Promise<Fixture> {
    const name = `Verification ${label} ${crypto.randomBytes(4).toString('hex')}`;
    const org = await OrganizationSetting.create({
      companyName: name,
      businessAddress: 'Verification fixture',
      deletionScheduledFor: new Date(Date.now() - 60_000),
    });
    const role = await Role.findOne({ where: { name: 'Owner', isSystem: true } });
    if (!role) throw new Error('The Owner system role is missing: bootstrapData did not seed the roles.');
    const user = await User.create({
      firstName: label,
      lastName: 'Fixture',
      name: `${label} Fixture`,
      phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`,
      email: `${label.toLowerCase()}-${crypto.randomBytes(4).toString('hex')}@verification.test`,
      organizationId: org.id,
      roleId: role.id,
      status: 'ACTIVE',
    });
    return { id: org.id as string, name, userId: user.id as number };
  }

  interface NewTableRows {
    ticketIds: string[];
  }

  /** Inserts one row per existing new table for an organization. Tables that do not exist are skipped. */
  async function seedNewTables(organization: Fixture): Promise<NewTableRows> {
    const ticketIds: string[] = [];
    if (await present('organization_entitlements')) {
      await run(`INSERT INTO "organization_entitlements" ("organizationId", "feature", "status") VALUES (:id, 'WORKZEN', 'ENABLED')`, { id: organization.id });
    }
    if (await present('organization_upgrade_requests')) {
      await run(
        `INSERT INTO "organization_upgrade_requests" ("organizationId", "requestedBy", "feature", "status") VALUES (:id, :userId, 'WORKZEN', 'PENDING')`,
        { id: organization.id, userId: organization.userId },
      );
    }
    if (await present('support_tickets')) {
      const rows = await select<{ id: string }>(
        `INSERT INTO "support_tickets" ("organizationId", "createdBy", "category", "subject") VALUES (:id, :userId, 'OTHER', 'Verification ticket') RETURNING "id"`,
        { id: organization.id, userId: organization.userId },
      );
      ticketIds.push(rows[0].id);
      if (await present('support_ticket_messages')) {
        for (const message of ['first message', 'second message']) {
          await run(`INSERT INTO "support_ticket_messages" ("ticketId", "senderId", "message") VALUES (:ticketId, :userId, :message)`, {
            ticketId: rows[0].id,
            userId: organization.userId,
            message,
          });
        }
      }
    }
    return { ticketIds };
  }

  async function countOrganizationRows(table: string, organizationId: string): Promise<number> {
    if (!(await present(table))) return -1; // -1 means the table does not exist
    return count(`SELECT count(*) AS n FROM "${table}" WHERE "organizationId" = :id`, { id: organizationId });
  }

  async function countMessages(ticketIds: string[]): Promise<number> {
    if (ticketIds.length === 0 || !(await present('support_ticket_messages'))) return 0;
    return count('SELECT count(*) AS n FROM "support_ticket_messages" WHERE "ticketId" IN (:ids)', { ids: ticketIds });
  }

  async function organizationExists(id: string): Promise<boolean> {
    return (await count('SELECT count(*) AS n FROM "organization_settings" WHERE "id" = :id', { id })) === 1;
  }

  async function userExists(id: number): Promise<boolean> {
    return (await count('SELECT count(*) AS n FROM "users" WHERE "id" = :id', { id })) === 1;
  }

  /** Makes any DELETE of the given organization's entitlement row fail. Test-only trigger in the disposable database. */
  async function blockEntitlementDelete(organizationId: string): Promise<void> {
    expect(organizationId).toMatch(/^[0-9a-f-]{36}$/); // interpolated below, so it must look like a UUID
    await run(
      `CREATE OR REPLACE FUNCTION verification_block_entitlement_delete() RETURNS trigger AS $$
       BEGIN
         IF OLD."organizationId" = '${organizationId}' THEN
           RAISE EXCEPTION 'verification: forced cleanup failure';
         END IF;
         RETURN OLD;
       END;
       $$ LANGUAGE plpgsql`,
    );
    await run(
      `CREATE TRIGGER verification_block_entitlement_delete BEFORE DELETE ON "organization_entitlements"
       FOR EACH ROW EXECUTE FUNCTION verification_block_entitlement_delete()`,
    );
  }

  async function unblockEntitlementDelete(): Promise<void> {
    await run('DROP TRIGGER IF EXISTS verification_block_entitlement_delete ON "organization_entitlements"');
    await run('DROP FUNCTION IF EXISTS verification_block_entitlement_delete()');
  }

  const ENTITLEMENTS = 'add-organization-entitlements.sql' as const;
  const UPGRADES = 'add-organization-upgrade-requests.sql' as const;
  const SUPPORT = 'add-support-tickets.sql' as const;

  beforeAll(async () => {
    ctx = await createDisposableDatabase(); // refuses unless every guard passes
    restoreNetwork = blockOutboundNetwork();
    restoreEnv = bindApplicationEnvironment(ctx);
    await openSqlConnection(ctx);
    jest.resetModules(); // the application's database module reads its environment when first imported
    app = (await import('../config/database')).default;
    await assertApplicationTargetsDisposable(ctx, app);
    await app.sync();

    const bootstrap = await import('../bootstrap');
    await bootstrap.bootstrapData(); // seeds the system roles into the disposable database only
    deletion = await import('../services/deletion.service');
    adminModule = await import('../services/admin.service');
    ({ OrganizationSetting } = await import('../models/organization.model'));
    ({ User } = await import('../models/user.model'));
    ({ Role } = await import('../models/role.model'));
    assertExternalConfigurationAbsent(); // nothing imported above may have reloaded external configuration
  });

  afterAll(async () => {
    try {
      if (ctx) await dropDisposableDatabase(ctx, app);
    } finally {
      restoreEnv?.();
      restoreNetwork?.();
    }
  });

  beforeEach(async () => {
    await unblockEntitlementDelete().catch(() => undefined); // the table may not exist yet
    await resetNewTables(ctx as DisposableDatabase);
    await wipeSyntheticData(ctx as DisposableDatabase);
  });

  it('PG1 none of the new tables exist: the purge completes and creates nothing', async () => {
    const a = await makeOrganization('A');
    const b = await makeOrganization('B');

    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).resolves.toEqual({ id: a.id });

    expect(await organizationExists(a.id)).toBe(false);
    expect(await userExists(a.userId)).toBe(false);
    expect(await organizationExists(b.id)).toBe(true);
    expect(await userExists(b.userId)).toBe(true);
    for (const table of ['organization_entitlements', 'organization_upgrade_requests', 'support_tickets', 'support_ticket_messages']) {
      expect(await present(table)).toBe(false); // the purge never creates a table
    }
  });

  it('PG2 all new tables exist: every cleanup runs before the organization, and another organization is untouched', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    await applyMigration(ctx as DisposableDatabase, UPGRADES);
    await applyMigration(ctx as DisposableDatabase, SUPPORT);
    const a = await makeOrganization('A');
    const b = await makeOrganization('B');
    const rowsA = await seedNewTables(a);
    const rowsB = await seedNewTables(b);
    expect(await countMessages(rowsA.ticketIds)).toBe(2);

    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).resolves.toEqual({ id: a.id });

    expect(await organizationExists(a.id)).toBe(false);
    for (const table of ['organization_entitlements', 'organization_upgrade_requests', 'support_tickets']) {
      expect(await countOrganizationRows(table, a.id)).toBe(0);
    }
    expect(await countMessages(rowsA.ticketIds)).toBe(0);

    // Organization isolation: B is exactly as it was.
    expect(await organizationExists(b.id)).toBe(true);
    for (const table of ['organization_entitlements', 'organization_upgrade_requests', 'support_tickets']) {
      expect(await countOrganizationRows(table, b.id)).toBe(1);
    }
    expect(await countMessages(rowsB.ticketIds)).toBe(2);
  });

  it('PG3 only the entitlement table exists', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    const a = await makeOrganization('A');
    await seedNewTables(a);

    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).resolves.toEqual({ id: a.id });

    expect(await organizationExists(a.id)).toBe(false);
    expect(await count('SELECT count(*) AS n FROM "organization_entitlements" WHERE "organizationId" = :id', { id: a.id })).toBe(0);
    expect(await present('support_tickets')).toBe(false);
  });

  it('PG4a entitlements and upgrade requests exist, support tables do not', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    await applyMigration(ctx as DisposableDatabase, UPGRADES);
    const a = await makeOrganization('A');
    await seedNewTables(a);

    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).resolves.toEqual({ id: a.id });

    expect(await organizationExists(a.id)).toBe(false);
    expect(await countOrganizationRows('organization_entitlements', a.id)).toBe(0);
    expect(await countOrganizationRows('organization_upgrade_requests', a.id)).toBe(0);
  });

  it('PG4b only the support tables exist', async () => {
    await applyMigration(ctx as DisposableDatabase, SUPPORT);
    const a = await makeOrganization('A');
    const rows = await seedNewTables(a);

    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).resolves.toEqual({ id: a.id });

    expect(await organizationExists(a.id)).toBe(false);
    expect(await countOrganizationRows('support_tickets', a.id)).toBe(0);
    expect(await countMessages(rows.ticketIds)).toBe(0);
  });

  it('PG4c support_tickets exists but support_ticket_messages does not: tickets are still cleaned', async () => {
    await applyMigration(ctx as DisposableDatabase, SUPPORT);
    await run('DROP TABLE "support_ticket_messages"');
    const a = await makeOrganization('A');
    await seedNewTables(a);

    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).resolves.toEqual({ id: a.id });

    expect(await organizationExists(a.id)).toBe(false);
    expect(await countOrganizationRows('support_tickets', a.id)).toBe(0);
  });

  it('PG4d DOCUMENTED LIMITATION: messages exist but support_tickets does not, so orphan messages are left behind', async () => {
    await applyMigration(ctx as DisposableDatabase, SUPPORT);
    const a = await makeOrganization('A');
    const rows = await seedNewTables(a);
    await run('DROP TABLE "support_tickets" CASCADE'); // also removes the messages' foreign key

    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).resolves.toEqual({ id: a.id });

    expect(await organizationExists(a.id)).toBe(false);
    // The limitation recorded in guide/licensing-step11.md: both support cleanups are skipped, so these remain.
    expect(await countMessages(rows.ticketIds)).toBe(2);
  });

  it('PG5 a failing cleanup rolls the whole purge back, and the purge succeeds once the failure is removed', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    const a = await makeOrganization('A');
    await seedNewTables(a);
    await blockEntitlementDelete(a.id);

    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).rejects.toThrow();

    // Everything is still there, including rows the purge deletes EARLIER in its sequence (the users).
    expect(await organizationExists(a.id)).toBe(true);
    expect(await userExists(a.userId)).toBe(true);
    expect(await countOrganizationRows('organization_entitlements', a.id)).toBe(1);

    await unblockEntitlementDelete();
    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).resolves.toEqual({ id: a.id });
    expect(await organizationExists(a.id)).toBe(false);
    expect(await countOrganizationRows('organization_entitlements', a.id)).toBe(0);
  });

  it('PG6 repeated purge: the second attempt is refused and changes nothing', async () => {
    const a = await makeOrganization('A');
    const b = await makeOrganization('B');

    await deletion.purgeOrganization(a.id, 'verification-actor', a.name);
    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).rejects.toMatchObject({ statusCode: 404 });
    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).rejects.toBeInstanceOf(adminModule.AdminError);

    expect(await organizationExists(b.id)).toBe(true);
  });

  it('PG7 the purge refuses a mistyped name and an organization that is not scheduled, and deletes nothing', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    const a = await makeOrganization('A');
    await seedNewTables(a);

    await expect(deletion.purgeOrganization(a.id, 'verification-actor', 'not the name')).rejects.toMatchObject({ statusCode: 400 });
    expect(await organizationExists(a.id)).toBe(true);

    await run('UPDATE "organization_settings" SET "deletionScheduledFor" = NULL WHERE "id" = :id', { id: a.id });
    await expect(deletion.purgeOrganization(a.id, 'verification-actor', a.name)).rejects.toMatchObject({ statusCode: 409 });
    expect(await organizationExists(a.id)).toBe(true);
    expect(await countOrganizationRows('organization_entitlements', a.id)).toBe(1);
  });

  it('PG8 the scheduled job path: one organization failing does not stop the others, and the failure is logged', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    const a = await makeOrganization('A');
    const b = await makeOrganization('B');
    await seedNewTables(a);
    await seedNewTables(b);
    await blockEntitlementDelete(a.id); // only A's cleanup fails

    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await deletion.purgeDueDeletions();
      const logged = errorSpy.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
      expect(logged).toContain(a.id); // the failure names the organization
    } finally {
      errorSpy.mockRestore();
    }

    expect(await organizationExists(a.id)).toBe(true); // rolled back
    expect(await countOrganizationRows('organization_entitlements', a.id)).toBe(1);
    expect(await organizationExists(b.id)).toBe(false); // purged normally
    expect(await countOrganizationRows('organization_entitlements', b.id)).toBe(0);
  });

  it('PG9 the schema assumption: the new tables are in the public schema the purge checks', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    await applyMigration(ctx as DisposableDatabase, UPGRADES);
    await applyMigration(ctx as DisposableDatabase, SUPPORT);
    const rows = await select<{ schema: string }>('SELECT current_schema() AS schema');
    expect(rows[0].schema).toBe('public');
    for (const table of ['organization_entitlements', 'organization_upgrade_requests', 'support_tickets', 'support_ticket_messages']) {
      expect(await present(table)).toBe(true);
    }
  });
});
