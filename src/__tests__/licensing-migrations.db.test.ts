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
  pgCode,
  requireSql,
  resetNewTables,
  wipeSyntheticData,
} from './helpers/verification-database';
import { isVerificationRequested } from './helpers/verification-guard';

// UNTESTED. Verifies the three licensing and support SQL migrations on a DISPOSABLE PostgreSQL database that the
// harness creates itself. It is skipped unless FLOWTRIUM_DB_VERIFICATION=1 and every guard in
// helpers/verification-guard.ts is satisfied. It uses synthetic organizations only, loads no .env file, and imports no
// application code at the top level, so skipping it touches nothing. It must never be pointed at a real database.
//
// What it does NOT show: that the migrations are safe on the production schema or data, or how they behave under
// production load. It shows how the migration files behave on a database built by sync() from the registered models.

const verification = isVerificationRequested() ? describe : describe.skip;

verification('licensing migrations on a disposable PostgreSQL database', () => {
  jest.setTimeout(120000);

  let ctx: DisposableDatabase | undefined;
  let app: Sequelize | undefined;
  let restoreEnv: (() => void) | undefined;
  let restoreNetwork: (() => void) | undefined;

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

  async function constraintNames(table: string): Promise<string[]> {
    const rows = await select<{ conname: string }>('SELECT conname FROM pg_constraint WHERE conrelid = to_regclass(:name)', {
      name: `public.${table}`,
    });
    return rows.map((row) => row.conname);
  }

  async function indexNames(table: string): Promise<string[]> {
    const rows = await select<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = :name`,
      { name: table },
    );
    return rows.map((row) => row.indexname);
  }

  async function columnNames(table: string): Promise<string[]> {
    const rows = await select<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = :name`,
      { name: table },
    );
    return rows.map((row) => row.column_name);
  }

  async function createOrg(name: string): Promise<string> {
    const rows = await select<{ id: string }>(
      `INSERT INTO "organization_settings" ("id", "companyName", "businessAddress", "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), :name, 'Verification fixture', NOW(), NOW()) RETURNING "id"`,
      { name },
    );
    return rows[0].id;
  }

  async function insertUpgrade(organizationId: string, status = 'PENDING'): Promise<void> {
    await run(
      `INSERT INTO "organization_upgrade_requests" ("organizationId", "requestedBy", "feature", "status")
       VALUES (:organizationId, 900001, 'WORKZEN', :status)`,
      { organizationId, status },
    );
  }

  async function expectPgError(action: () => Promise<unknown>, code: string): Promise<void> {
    let caught: unknown;
    try {
      await action();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(pgCode(caught)).toBe(code);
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
    assertExternalConfigurationAbsent();
    await assertApplicationTargetsDisposable(ctx, app);
    await app.sync(); // baseline schema: only the models registered in config/database.ts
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
    await resetNewTables(ctx as DisposableDatabase);
    await wipeSyntheticData(ctx as DisposableDatabase);
  });

  it('MT0 startup sync() of the registered models creates none of the new tables', async () => {
    for (const table of [
      'organization_entitlements',
      'organization_entitlement_markers',
      'organization_upgrade_requests',
      'support_tickets',
      'support_ticket_messages',
    ]) {
      expect(await present(table)).toBe(false);
    }
  });

  it('MT1 entitlement migration: first application creates the table, constraints, indexes and marker table', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);

    expect(await present('organization_entitlements')).toBe(true);
    expect(await present('organization_entitlement_markers')).toBe(true);
    expect(await constraintNames('organization_entitlements')).toEqual(
      expect.arrayContaining([
        'organization_entitlements_pkey',
        'organization_entitlements_status_check',
        'organization_entitlements_organization_fk',
      ]),
    );
    expect(await indexNames('organization_entitlements')).toEqual(
      expect.arrayContaining(['organization_entitlements_org_feature_unique', 'organization_entitlements_feature_status_index']),
    );
    expect(await columnNames('organization_entitlements')).toEqual(
      expect.arrayContaining(['id', 'organizationId', 'feature', 'status', 'grantedBy', 'grantedAt', 'revokedBy', 'revokedAt', 'notes', 'createdAt', 'updatedAt']),
    );
  });

  it('MT2 entitlement migration: a rerun is safe and changes nothing', async () => {
    await createOrg('Verification MT2 customer');
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    const before = await count('SELECT count(*) AS n FROM "organization_entitlements"');
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    expect(await count('SELECT count(*) AS n FROM "organization_entitlements"')).toBe(before);
    expect(await count('SELECT count(*) AS n FROM "organization_entitlement_markers"')).toBe(1);
  });

  it('MT3 grandfathering: existing customer organizations receive WORKZEN exactly once; the platform organization does not', async () => {
    const platform = await createOrg('Flowtrium Platform');
    const customerA = await createOrg('Verification MT3 customer A');
    const customerB = await createOrg('Verification MT3 customer B');

    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);

    for (const id of [customerA, customerB]) {
      const rows = await select<{ feature: string; status: string; grantedBy: number | null; notes: string | null }>(
        'SELECT "feature", "status", "grantedBy", "notes" FROM "organization_entitlements" WHERE "organizationId" = :id',
        { id },
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ feature: 'WORKZEN', status: 'ENABLED', grantedBy: null });
      expect(rows[0].notes).toContain('Granted by migration');
    }
    expect(await count('SELECT count(*) AS n FROM "organization_entitlements" WHERE "organizationId" = :id', { id: platform })).toBe(0);
    expect(await count('SELECT count(*) AS n FROM "organization_entitlement_markers" WHERE "name" = :name', { name: 'workzen_grandfather_v1' })).toBe(1);
  });

  it('MT4 marker: new organizations stay Core-only, and a rerun neither adds rows nor overwrites a change', async () => {
    const existing = await createOrg('Verification MT4 existing');
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);

    const later = await createOrg('Verification MT4 created after the migration');
    await run(`UPDATE "organization_entitlements" SET "status" = 'DISABLED', "revokedAt" = NOW() WHERE "organizationId" = :id`, { id: existing });

    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);

    // The organization created after the first run is not grandfathered by the rerun.
    expect(await count('SELECT count(*) AS n FROM "organization_entitlements" WHERE "organizationId" = :id', { id: later })).toBe(0);
    // A row a Super Admin changed is never overwritten.
    const rows = await select<{ status: string }>('SELECT "status" FROM "organization_entitlements" WHERE "organizationId" = :id', { id: existing });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('DISABLED');
    expect(await count('SELECT count(*) AS n FROM "organization_entitlement_markers"')).toBe(1);
  });

  it('MT5 entitlement migration: a failing run rolls back completely and leaves the connection usable', async () => {
    const org = await createOrg('Verification MT5 customer');
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);

    // Rebuild a "half-migrated" state: the foreign key is gone, an orphan row exists, and the marker table is missing.
    await run('ALTER TABLE "organization_entitlements" DROP CONSTRAINT "organization_entitlements_organization_fk"');
    await run(`INSERT INTO "organization_entitlements" ("organizationId", "feature", "status") VALUES (gen_random_uuid(), 'WORKZEN', 'ENABLED')`);
    await run('DROP TABLE "organization_entitlement_markers"');

    // Re-adding the foreign key must fail on the orphan row, which aborts the migration transaction.
    await expectPgError(() => applyMigration(ctx as DisposableDatabase, ENTITLEMENTS), '23503');

    expect(await present('organization_entitlement_markers')).toBe(false); // nothing after the failed step was kept
    expect(await count('SELECT count(*) AS n FROM "organization_entitlements"')).toBe(2); // the grant and the orphan, untouched
    expect(await count('SELECT count(*) AS n FROM "organization_entitlements" WHERE "organizationId" = :id', { id: org })).toBe(1);
    expect(await count('SELECT 1 AS n')).toBe(1); // the connection recovered from the aborted transaction
  });

  it('MT6 upgrade-request migration: first application and rerun', async () => {
    await applyMigration(ctx as DisposableDatabase, UPGRADES);
    await applyMigration(ctx as DisposableDatabase, UPGRADES);

    expect(await present('organization_upgrade_requests')).toBe(true);
    expect(await constraintNames('organization_upgrade_requests')).toEqual(
      expect.arrayContaining(['organization_upgrade_requests_pkey', 'organization_upgrade_requests_status_check', 'organization_upgrade_requests_organization_fk']),
    );
    expect(await indexNames('organization_upgrade_requests')).toEqual(
      expect.arrayContaining([
        'organization_upgrade_requests_one_pending',
        'organization_upgrade_requests_org_created_index',
        'organization_upgrade_requests_status_index',
      ]),
    );
  });

  it('MT7 upgrade requests: one PENDING per organization and feature, unlimited history', async () => {
    const orgX = await createOrg('Verification MT7 organization X');
    const orgY = await createOrg('Verification MT7 organization Y');
    await applyMigration(ctx as DisposableDatabase, UPGRADES);

    await insertUpgrade(orgX, 'PENDING');
    await expectPgError(() => insertUpgrade(orgX, 'PENDING'), '23505'); // a second PENDING for the same organization
    await insertUpgrade(orgX, 'APPROVED'); // history rows are unaffected by the partial index
    await insertUpgrade(orgX, 'REJECTED');
    await insertUpgrade(orgY, 'PENDING'); // another organization may have its own PENDING request

    await run(`UPDATE "organization_upgrade_requests" SET "status" = 'APPROVED' WHERE "organizationId" = :id AND "status" = 'PENDING'`, { id: orgX });
    await insertUpgrade(orgX, 'PENDING'); // once reviewed, a new PENDING request is allowed

    expect(await count('SELECT count(*) AS n FROM "organization_upgrade_requests" WHERE "organizationId" = :id', { id: orgX })).toBe(4);
    expect(await count(`SELECT count(*) AS n FROM "organization_upgrade_requests" WHERE "status" = 'PENDING'`)).toBe(2);
  });

  it('MT8 support-ticket migration: first application and rerun', async () => {
    await applyMigration(ctx as DisposableDatabase, SUPPORT);
    await applyMigration(ctx as DisposableDatabase, SUPPORT);

    expect(await present('support_tickets')).toBe(true);
    expect(await present('support_ticket_messages')).toBe(true);
    expect(await constraintNames('support_tickets')).toEqual(
      expect.arrayContaining([
        'support_tickets_pkey',
        'support_tickets_category_check',
        'support_tickets_status_check',
        'support_tickets_priority_check',
        'support_tickets_organization_fk',
      ]),
    );
    expect(await constraintNames('support_ticket_messages')).toEqual(
      expect.arrayContaining(['support_ticket_messages_pkey', 'support_ticket_messages_message_check', 'support_ticket_messages_ticket_fk']),
    );
    expect(await indexNames('support_tickets')).toEqual(
      expect.arrayContaining(['support_tickets_org_updated_index', 'support_tickets_org_creator_index', 'support_tickets_status_index', 'support_tickets_category_index']),
    );
    expect(await indexNames('support_ticket_messages')).toEqual(expect.arrayContaining(['support_ticket_messages_ticket_created_index']));
  });

  it('MT9 foreign keys are RESTRICT: an organization or ticket with children cannot be deleted', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    await applyMigration(ctx as DisposableDatabase, UPGRADES);
    await applyMigration(ctx as DisposableDatabase, SUPPORT);
    const org = await createOrg('Verification MT9 organization');

    await run(`INSERT INTO "organization_entitlements" ("organizationId", "feature", "status") VALUES (:id, 'WORKZEN', 'ENABLED')`, { id: org });
    await insertUpgrade(org, 'PENDING');
    const tickets = await select<{ id: string }>(
      `INSERT INTO "support_tickets" ("organizationId", "createdBy", "category", "subject") VALUES (:id, 900001, 'OTHER', 'Verification ticket') RETURNING "id"`,
      { id: org },
    );
    const ticketId = tickets[0].id;
    await run(`INSERT INTO "support_ticket_messages" ("ticketId", "senderId", "message") VALUES (:ticketId, 900001, 'hello')`, { ticketId });

    // Parents with children are protected.
    await expectPgError(() => run('DELETE FROM "organization_settings" WHERE "id" = :id', { id: org }), '23503');
    await expectPgError(() => run('DELETE FROM "support_tickets" WHERE "id" = :ticketId', { ticketId }), '23503');

    // A child cannot point at a missing parent.
    await expectPgError(
      () => run(`INSERT INTO "organization_entitlements" ("organizationId", "feature", "status") VALUES (gen_random_uuid(), 'WORKZEN', 'ENABLED')`),
      '23503',
    );
    await expectPgError(
      () => run(`INSERT INTO "support_ticket_messages" ("ticketId", "senderId", "message") VALUES (gen_random_uuid(), 900001, 'orphan')`),
      '23503',
    );

    // The correct child-first order works.
    await run('DELETE FROM "support_ticket_messages" WHERE "ticketId" = :ticketId', { ticketId });
    await run('DELETE FROM "support_tickets" WHERE "organizationId" = :id', { id: org });
    await run('DELETE FROM "organization_upgrade_requests" WHERE "organizationId" = :id', { id: org });
    await run('DELETE FROM "organization_entitlements" WHERE "organizationId" = :id', { id: org });
    await run('DELETE FROM "organization_settings" WHERE "id" = :id', { id: org });
    expect(await count('SELECT count(*) AS n FROM "organization_settings" WHERE "id" = :id', { id: org })).toBe(0);
  });

  it('MT10 CHECK constraints reject invalid values', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    await applyMigration(ctx as DisposableDatabase, UPGRADES);
    await applyMigration(ctx as DisposableDatabase, SUPPORT);
    const org = await createOrg('Verification MT10 organization');

    await expectPgError(
      () => run(`INSERT INTO "organization_entitlements" ("organizationId", "feature", "status") VALUES (:id, 'WORKZEN', 'BOGUS')`, { id: org }),
      '23514',
    );
    await expectPgError(() => insertUpgrade(org, 'BOGUS'), '23514');
    await expectPgError(
      () => run(`INSERT INTO "support_tickets" ("organizationId", "createdBy", "category", "subject") VALUES (:id, 900001, 'BOGUS', 'x')`, { id: org }),
      '23514',
    );
    await expectPgError(
      () => run(`INSERT INTO "support_tickets" ("organizationId", "createdBy", "category", "subject", "status") VALUES (:id, 900001, 'OTHER', 'x', 'BOGUS')`, { id: org }),
      '23514',
    );
    const tickets = await select<{ id: string }>(
      `INSERT INTO "support_tickets" ("organizationId", "createdBy", "category", "subject") VALUES (:id, 900001, 'OTHER', 'Verification ticket') RETURNING "id"`,
      { id: org },
    );
    await expectPgError(
      () => run(`INSERT INTO "support_ticket_messages" ("ticketId", "senderId", "message") VALUES (:ticketId, 900001, '')`, { ticketId: tickets[0].id }),
      '23514',
    );
  });

  it('MT11 model-to-schema compatibility (registers the four models in THIS test process only)', async () => {
    await applyMigration(ctx as DisposableDatabase, ENTITLEMENTS);
    await applyMigration(ctx as DisposableDatabase, UPGRADES);
    await applyMigration(ctx as DisposableDatabase, SUPPORT);

    const { OrganizationEntitlement, EntitlementStatus } = await import('../models/organization-entitlement.model');
    const { OrganizationUpgradeRequest, UpgradeRequestStatus } = await import('../models/organization-upgrade-request.model');
    const { SupportTicket, SupportTicketCategory } = await import('../models/support-ticket.model');
    const { SupportTicketMessage } = await import('../models/support-ticket-message.model');

    // Registration happens on the in-process Sequelize instance only. It does not edit config/database.ts and never calls sync().
    (app as Sequelize & { addModels: (models: unknown[]) => void }).addModels([
      OrganizationEntitlement,
      OrganizationUpgradeRequest,
      SupportTicket,
      SupportTicketMessage,
    ]);

    const pairs: Array<[string, string[], string[]]> = [
      ['organization_entitlements', Object.keys(OrganizationEntitlement.rawAttributes), (OrganizationEntitlement.options.indexes ?? []).map((i) => i.name ?? '')],
      ['organization_upgrade_requests', Object.keys(OrganizationUpgradeRequest.rawAttributes), (OrganizationUpgradeRequest.options.indexes ?? []).map((i) => i.name ?? '')],
      ['support_tickets', Object.keys(SupportTicket.rawAttributes), (SupportTicket.options.indexes ?? []).map((i) => i.name ?? '')],
      ['support_ticket_messages', Object.keys(SupportTicketMessage.rawAttributes), (SupportTicketMessage.options.indexes ?? []).map((i) => i.name ?? '')],
    ];
    for (const [table, modelColumns, modelIndexes] of pairs) {
      // The model and the table describe exactly the same columns, and every declared index exists in the database.
      expect([...modelColumns].sort()).toEqual([...(await columnNames(table))].sort());
      expect(await indexNames(table)).toEqual(expect.arrayContaining(modelIndexes));
    }

    // Round trips through the models, against the migrated tables.
    const org = await createOrg('Verification MT11 organization');
    const entitlement = await OrganizationEntitlement.create({ organizationId: org, feature: 'WORKZEN', status: EntitlementStatus.ENABLED, grantedBy: 900001 });
    expect((await OrganizationEntitlement.findByPk(entitlement.id))?.status).toBe('ENABLED');

    await OrganizationUpgradeRequest.create({ organizationId: org, requestedBy: 900001, feature: 'WORKZEN', status: UpgradeRequestStatus.PENDING });
    let duplicate: unknown;
    try {
      await OrganizationUpgradeRequest.create({ organizationId: org, requestedBy: 900001, feature: 'WORKZEN', status: UpgradeRequestStatus.PENDING });
    } catch (err) {
      duplicate = err;
    }
    expect(pgCode(duplicate)).toBe('23505');

    const ticket = await SupportTicket.create({ organizationId: org, createdBy: 900001, category: SupportTicketCategory.OTHER, subject: 'Verification ticket' });
    expect(ticket.status).toBe('OPEN');
    await SupportTicketMessage.create({ ticketId: ticket.id, senderId: 900001, message: 'hello' });
    expect(await SupportTicketMessage.count({ where: { ticketId: ticket.id } })).toBe(1);
  });
});
