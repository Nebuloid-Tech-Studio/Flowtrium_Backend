import 'reflect-metadata';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import { Server } from 'http';
import os from 'os';
import path from 'path';
import type { Sequelize } from 'sequelize';
import { AccessLevel, DayOfWeek, DriveType, HolidayType, ProjectStatus as ProjectStatusEnum, Role, ShiftType } from '../types';
import { ADMIN, RestrictedConnection, connectRestricted, grantApplicationRole, psql, runFile, sql } from './helpers/canonical-lineage';

// Opt-in: needs CANONICAL_LINEAGE_DB_TESTS=1 and a LOCAL PostgreSQL server (superuser) with psql.
//
// The modules that the design workflow suite does not reach, with their real services on a real database, connected as the restricted
// production role. Only the network is replaced: Google's clients, WorkZen's HTTP API and e-mail. Every refused statement is recorded
// below Sequelize, so a right that is missing is found even where the application swallows the error. The last test compares what was
// written with what the role was granted: no granted write on these tables may be one that nothing uses.
const live = process.env.CANONICAL_LINEAGE_DB_TESTS === '1' ? describe : describe.skip;

jest.setTimeout(120_000);

const WORKZEN = 'https://api.workzen.example.test/api/v1';
const WEBHOOK_SECRET = 'synthetic-webhook-secret';

live('every other module as the restricted application role (PostgreSQL)', () => {
  const database = `restricted_modules_${crypto.randomBytes(6).toString('hex')}`;
  const originalEnv = { ...process.env };
  const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'flowtrium-modules-'));
  const realFetch = global.fetch;

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const M: Record<string, any> = {};
  const S: Record<string, any> = {};
  let connection: RestrictedConnection;
  let server: Server;
  let base = '';
  let superAdmin: { id: number; email: string };
  let org = '';
  let projectId = '';
  let owner: any;
  let manager: any;
  let coManager: any;
  let staff: any;
  const workzenCalls: string[] = [];

  const settle = () => new Promise((resolve) => setTimeout(resolve, 600)); // notices and activity are written after an action returns
  const person = async (name: string, role: string) => {
    const found = await M.Role.findOne({ where: { name: role, isSystem: true } });
    return M.User.create({
      firstName: name,
      lastName: 'Test',
      name: `${name} Test`,
      phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`,
      email: `${name.toLowerCase()}@modules.test`,
      organizationId: org,
      roleId: found.id,
      status: 'ACTIVE',
    });
  };

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  /** WorkZen's side of connecting, webhooks and disconnecting. */
  const workzen = (url: string, init?: RequestInit): Response => {
    const route = `${init?.method ?? 'GET'} ${url.slice(WORKZEN.length)}`;
    workzenCalls.push(route);
    if (route === 'POST /integrations/oauth/token') {
      return json({
        access_token: 'at-synthetic',
        refresh_token: 'rt-synthetic',
        expires_in: 3600,
        scope: 'attendance:read employees:read webhooks:manage',
        connection: { id: 'wz-connection', organization_id: 'wz-org', external_organization_id: org, status: 'ACTIVE' },
      });
    }
    if (route === 'POST /integration/v1/webhooks') return json({ data: { subscription: { id: `sub-${workzenCalls.length}`, status: 'ACTIVE' }, secret: WEBHOOK_SECRET } }, 201);
    if (route.startsWith('DELETE /integration/v1/webhooks/') || route === 'POST /integrations/oauth/revoke') return json({ data: {} });
    return json({ error: { code: 'NOT_FOUND', message: 'not part of this test' }, requestId: 'rid' }, 404);
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      JWT_ACCESS_SECRET: 'modules-access-secret',
      JWT_REFRESH_SECRET: 'modules-refresh-secret',
      SUPERADMIN_EMAIL: 'superadmin@modules.test',
      SUPERADMIN_PASSWORD: 'modules-only-not-a-secret',
      UPLOAD_DIR: uploads,
      GOOGLE_CLIENT_ID: 'synthetic-client',
      GOOGLE_CLIENT_SECRET: 'synthetic-client-secret',
      GOOGLE_REDIRECT_URI: 'https://flowtrium.example.test/api/google/callback',
      GOOGLE_ENCRYPTION_KEY: 'a'.repeat(64),
      GOOGLE_STATE_SECRET: 'synthetic-state-secret',
      WORKZEN_API_BASE_URL: WORKZEN,
      WORKZEN_AUTHORIZE_URL: `${WORKZEN}/integrations/oauth/authorize`,
      WORKZEN_TOKEN_URL: `${WORKZEN}/integrations/oauth/token`,
      WORKZEN_CLIENT_ID: 'wzc_test_client_id',
      WORKZEN_CLIENT_SECRET: 'test-client-secret-value-0000',
      WORKZEN_CALLBACK_URL: 'https://flowtrium.example.test/api/organization/workzen/callback',
      WORKZEN_WEBHOOK_PUBLIC_URL: 'https://flowtrium.example.test',
      WORKZEN_ENCRYPTION_KEY: 'b'.repeat(64),
      DB_NAME: database,
      DB_USER: ADMIN.user,
      DB_PASSWORD: ADMIN.password,
    });
    sql('postgres', `CREATE DATABASE "${database}"`);
    const asAdmin = (await import('../config/database')).default as unknown as Sequelize;
    await asAdmin.sync();
    // Created by its own migration in production, and only cleaned up by the organisation purge.
    const support = runFile(database, '../add-support-tickets.sql');
    if (!support.ok) throw new Error(support.err);

    connection = await connectRestricted(database, asAdmin);

    const email = { sendInvitationEmail: jest.fn(), sendPasswordSetupEmail: jest.fn(), sendPasswordResetEmail: jest.fn() };
    jest.doMock('../services/email.service', () => email);
    global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(WORKZEN)) return workzen(url, init);
      if (url.startsWith(base) && base) return realFetch(input, init);
      throw new Error(`no network in this suite: ${url}`);
    }) as typeof fetch;

    // As app.ts does after the schema check, but as the restricted role on an empty database.
    const bootstrap = await import('../bootstrap');
    await bootstrap.bootstrapData();
    await bootstrap.syncSuperAdmin();

    M.User = (await import('../models/user.model')).User;
    M.Role = (await import('../models/role.model')).Role;
    M.Organization = (await import('../models/organization.model')).OrganizationSetting;
    M.Project = (await import('../models/project.model')).Project;
    M.ProjectStatus = (await import('../models/project-status.model')).ProjectStatus;
    M.Permission = (await import('../models/permission.model')).Permission;
    M.Entitlement = (await import('../models/organization-entitlement.model')).OrganizationEntitlement;
    M.Connection = (await import('../models/workzen-connection.model')).WorkzenConnection;
    M.Invite = (await import('../models/chat-space-invite.model')).ChatSpaceInvite;
    superAdmin = await M.User.findOne({ where: { email: 'superadmin@modules.test' } });
    S.access = await import('../services/access-request.service');
  });

  afterEach(async () => {
    await settle();
    expect(connection.denied).toEqual([]);
  });

  afterAll(async () => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await connection?.db.close();
    psql('postgres', ['-c', `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`]);
    if (connection) psql('postgres', ['-c', `DROP ROLE IF EXISTS ${connection.role}`]);
    fs.rmSync(uploads, { recursive: true, force: true });
    process.env = originalEnv;
  });

  it('initialises an organisation: an access request is rejected, sent again and approved', async () => {
    const request = () => S.access.createAccessRequest('Olga', 'Owner', '+1000000001', 'owner@modules.test', 'Owner', 'Modules Ltd');
    await S.access.rejectAccessRequest((await request()).id, 'Not yet');
    owner = await S.access.approveAccessRequest((await request()).id, superAdmin.id);
    org = owner.organizationId;
    manager = await person('Manager', 'Manager');
    coManager = await person('Helper', 'Manager');
    staff = await person('Staff', 'Employee');
    const status = await M.ProjectStatus.findOne({ where: { organizationId: org, isDefault: true } });
    const project = await M.Project.create({
      organizationId: org,
      projectCode: 'PRJ-MODULES',
      name: 'Modules',
      statusId: status.id,
      status: ProjectStatusEnum.ACTIVE,
      ownerId: owner.id,
      managerId: manager.id,
      createdBy: owner.id,
    });
    projectId = project.id;
    expect(await M.ProjectStatus.count({ where: { organizationId: org } })).toBe(6);
  });

  it('attendance and devices: register, check in, break, check out, automatic close, reports, revoke', async () => {
    const attendance = await import('../services/attendance.service');
    const devices = await import('../services/device-agent.service');
    const device = await devices.registerAgent(org, owner.id, { name: 'Laptop', deviceType: 'DESKTOP' });
    expect(await devices.authenticateAgent(org, device.agentKey, device.agentSecret)).not.toBeNull();
    const checkIn = () => attendance.checkIn(org, staff.id, device.id, { workMode: 'WFO', checkInRequestId: crypto.randomUUID() }, '127.0.0.1');

    const first = await checkIn();
    const onBreak = await attendance.transitionAttendance(org, staff.id, device.id, 'break-start', { sessionId: first.session.id, reason: 'Lunch' });
    await attendance.transitionAttendance(org, staff.id, device.id, 'break-end', { sessionId: first.session.id, breakId: onBreak.breaks[0].id });
    const second = await checkIn();
    expect(second.autoClosedSessionId).toBe(first.session.id);
    await attendance.transitionAttendance(org, staff.id, device.id, 'check-out', { sessionId: second.session.id });
    expect(await attendance.getCurrentSession(org, staff.id)).toBeNull();
    expect((await attendance.listSessions(org, { employeeId: staff.id })).meta.total).toBe(2);
    await attendance.getSummary(org, {});
    expect(await devices.listAgents(org)).toHaveLength(1);
    await devices.changeAgent(org, owner.id, device.id, { name: 'Old laptop' });
    expect((await devices.changeAgent(org, owner.id, device.id, {}, true)).revokedAt).not.toBeNull();
  });

  it('licensing: an upgrade request is rejected, repeated and approved; access is revoked and granted again', async () => {
    const tenant = await import('../services/upgrade-request.service');
    const review = await import('../services/upgrade-request-review.service');
    const admin = await import('../services/admin.service');
    const reviewer = { id: superAdmin.id, email: superAdmin.email };
    const submit = async () => {
      await tenant.submitWorkzenRequest(org, owner.id, Role.OWNER, 'Please');
      return (await review.listUpgradeRequests({ status: 'PENDING', organizationId: org }))[0].id;
    };
    await review.rejectUpgradeRequest(await submit(), reviewer, 'Not yet');
    await review.approveUpgradeRequest(await submit(), reviewer, null);
    expect(await tenant.getWorkzenRequestState(org)).toMatchObject({ requestStatus: 'APPROVED', enabled: true });
    await admin.setWorkzenAccess(org, false, superAdmin.email, superAdmin.id);
    await admin.setWorkzenAccess(org, true, superAdmin.email, superAdmin.id);
    expect(await M.Entitlement.count({ where: { organizationId: org, status: 'ENABLED' } })).toBe(1);
    const audit = await import('../services/audit.service');
    expect((await audit.listAuditLogs()).length).toBeGreaterThanOrEqual(5);
  });

  it('Google Drive and Calendar: connect, reconnect, disconnect, connect again', async () => {
    const drive = await import('../services/google-drive.service');
    const calendar = await import('../services/google-calendar.service');
    const tokens = { accessToken: 'at', refreshToken: 'rt', expiresAt: new Date(Date.now() + 3_600_000), scopes: ['openid'] };
    const info = { email: 'owner@modules.test', displayName: 'Olga', photoLink: null, driveId: null, driveType: DriveType.MY_DRIVE };
    for (let round = 0; round < 2; round++) {
      await drive.persistIntegration(org, owner.id, tokens, info);
      expect(await drive.getValidAccessToken(org)).toBe('at');
      await drive.disconnectIntegration(org);
      await calendar.persistCredential(org, staff.id, tokens);
      expect(await calendar.getValidAccessToken(org, staff.id)).toBe('at');
      await calendar.disconnectCredential(org, staff.id);
    }
    expect((await drive.getIntegration(org))!.status).toBe('DISCONNECTED');
  });

  it('Google Chat: credentials, the company space, personal chats, spaces, invitations and unread marks', async () => {
    const { google } = await import('googleapis');
    let personalChat = 'spaces/dm-1';
    const spaces = {
      create: async () => ({ data: { name: 'spaces/company', displayName: 'Modules Ltd', spaceType: 'SPACE' } }),
      setup: async () => ({ data: { name: 'spaces/team' } }),
      findDirectMessage: async () => ({ data: { name: personalChat } }),
      list: async () => ({ data: { spaces: [{ name: 'spaces/company' }, { name: 'spaces/team', displayName: 'Team' }, { name: 'spaces/dm-2' }] } }),
      messages: { list: async () => ({ data: { messages: [] } }) },
    };
    jest.spyOn(google as any, 'chat').mockReturnValue({ spaces });
    jest.spyOn(google as any, 'oauth2').mockReturnValue({ userinfo: { get: async () => ({ data: { id: '42' } }) } });

    const chat = await import('../services/google-chat.service');
    const conversations = await import('../services/google-chat-conversations.service');
    const unread = await import('../services/google-chat-unread.service');
    const tokens = { accessToken: 'at', refreshToken: 'rt', expiresAt: new Date(Date.now() + 3_600_000), scopes: ['openid'], idToken: null };
    for (const user of [owner, staff]) await chat.persistCredential(org, user.id, tokens);

    expect((await chat.ensureOrganizationSpace(org, owner.id)).spaceId).toBe('company');
    await conversations.openDirectMessage(org, owner.id, staff.id);
    personalChat = 'spaces/dm-2'; // Google hands out another conversation, so the stored one is replaced
    await conversations.openDirectMessage(org, owner.id, staff.id);
    await conversations.createSpace(org, owner.id, 'Team', [staff.id]);
    expect(await M.Invite.count({ where: { organizationId: org, userId: staff.id } })).toBe(1);

    const listed = await conversations.listConversations(org, staff.id);
    expect(listed.conversations.map((c) => c.spaceId).sort()).toEqual(['company', 'dm-2', 'team']);
    expect(await M.Invite.count({ where: { organizationId: org } })).toBe(0); // accepted in Google, so removed here
    await unread.getUnreadSummary(org, staff.id);
    await unread.markConversationRead(org, staff.id, 'team');
    await chat.disconnectCredential(org, staff.id);
  });

  it('WorkZen: connect, receive signed events once and in order, disconnect, connect again', async () => {
    const workzenConnection = await import('../services/workzen-connection.service');
    const webhooks = await import('../services/workzen-webhook.service');
    const { signWorkzenPayload } = await import('../utils/workzen-webhook');
    const connect = async () => {
      const url = new URL(await workzenConnection.startConnection(owner.id, org));
      await workzenConnection.completeConnection('one-time-code', url.searchParams.get('state')!);
      expect(await workzenConnection.getConnectionStatus(org)).toMatchObject({ connected: true, webhookActive: true });
    };
    await connect();
    expect(await workzenConnection.getValidAccessToken(org)).toBe('at-synthetic');

    const row = await M.Connection.findOne({ where: { organizationId: org } });
    const deliver = (id: string, sequence: number) => {
      const body = Buffer.from(
        JSON.stringify({ id, type: 'attendance.started', sequence, occurredAt: new Date().toISOString(), organizationId: 'wz-org', data: { a: 1 } }),
      );
      const now = Math.floor(Date.now() / 1000);
      return webhooks.receiveWorkzenDelivery(row.id, body, `t=${now},v1=${signWorkzenPayload(WEBHOOK_SECRET, now, body)}`);
    };
    expect(await deliver('evt-2', 2)).toMatchObject({ kind: 'ACCEPTED', outcome: 'RECORDED' });
    expect(await deliver('evt-1', 1)).toMatchObject({ kind: 'ACCEPTED', outcome: 'OUT_OF_ORDER' });
    expect(await deliver('evt-2', 2)).toMatchObject({ kind: 'DUPLICATE' });

    await workzenConnection.disconnectConnection(org);
    expect(await workzenConnection.getConnectionStatus(org)).toMatchObject({ connected: false, webhookActive: false });
    await connect();
    expect(workzenCalls.filter((call) => call === 'POST /integration/v1/webhooks')).toHaveLength(2);
  });

  it('administration: departments, schedule, holidays, templates, workflow, defaults, roles, permissions, capacity, invitations', async () => {
    const departments = await import('../services/department.service');
    const department = (await departments.createDepartment(org, owner.id, { name: 'Laboratory' })) as any;
    await departments.updateDepartment(org, department.id, { description: 'Changed' });
    await departments.deleteDepartment(org, department.id);

    const schedule = await import('../services/organization-schedule.service');
    await schedule.upsertSchedule(org, '09:00', '17:00', ShiftType.MORNING, [DayOfWeek.SUNDAY]);
    await schedule.upsertSchedule(org, '10:00', '18:00', ShiftType.MORNING, [DayOfWeek.SATURDAY, DayOfWeek.SUNDAY]);
    const holiday = await schedule.createHoliday(org, { name: 'Founding day', holidayDate: '2027-01-04', holidayType: HolidayType.COMPANY });
    await schedule.updateHoliday(org, holiday.id, { name: 'Company day' });
    await schedule.deleteHoliday(org, holiday.id);

    const templates = await import('../services/project-template.service');
    const tasks = [{ taskName: 'First', priority: 'MEDIUM' }];
    const template = (await templates.createTemplate(org, owner.id, { name: 'Site', category: 'CUSTOM', defaultStatus: 'ON_TRACK', tasks })) as any;
    await templates.updateTemplate(org, template.id, owner.id, { name: 'Website', tasks });
    await templates.deleteTemplate(org, template.id);

    await (await import('../services/approval-workflow.service')).updateWorkflow(org, owner.id, { autoNotifyManager: true });
    await (await import('../services/project-defaults.service')).updateDefaults(org, owner.id, { defaultPriority: 'HIGH' });

    const roles = await import('../services/role.service');
    const permission = await M.Permission.findOne({ where: { key: 'VIEW_TASKS' } });
    const role = await roles.createRole({ name: 'Auditor' } as any, org);
    for (const accessLevel of [AccessLevel.VIEW, AccessLevel.NONE]) await roles.updateRolePermissions(role.id, org, [{ permissionId: permission.id, accessLevel }] as any);
    await roles.deleteRole(role.id, org);

    const personal = await import('../services/user-permissions.service');
    await personal.updateUserPermissions(org, staff.id, staff.roleId, [{ permissionId: permission.id, accessLevel: AccessLevel.FULL }]);
    await personal.updateUserPermissions(org, staff.id, staff.roleId, [{ permissionId: permission.id, accessLevel: null }]);

    const capacity = await import('../services/team-capacity.service');
    for (const hours of [30, 40]) await capacity.setWeeklyHours(org, owner.id, staff.id, hours);

    const invitations = await import('../services/invitation.service');
    const inviter = { userId: owner.id, email: owner.email, orgId: org, role: Role.OWNER } as any;
    const invitation = await invitations.createInvitation(inviter, 'guest@modules.test', 'Employee');
    await invitations.resendInvitation(inviter, invitation.id);
    await invitations.cancelInvitation(inviter, invitation.id);
  });

  it('projects: co-managers, milestones, files with folders and versions, and a deletion request', async () => {
    const asOwner = { userId: owner.id, role: Role.OWNER };
    const helpers = await import('../services/project-co-manager.service');
    await helpers.addCoManager(org, projectId, coManager.id, { canCreateTasks: true }, asOwner);
    await helpers.updateCoManager(org, projectId, coManager.id, { canCreateTasks: false, canEditTasks: true }, asOwner);
    await helpers.removeCoManager(org, projectId, coManager.id, asOwner);
    const deletion = await helpers.requestProjectDeletion(org, projectId, { userId: manager.id, role: Role.MANAGER });
    await helpers.decideDeletionRequest(org, deletion.id, 'REJECT', asOwner);

    const milestones = await import('../services/project-milestone.service');
    const milestone = await milestones.createMilestone(org, projectId, asOwner, { title: 'Launch', dueDate: '2027-02-01' });
    await milestones.updateMilestone(org, projectId, milestone.id, asOwner, { completed: true });
    await milestones.removeMilestone(org, projectId, milestone.id, asOwner);

    const files = await import('../services/project-attachment.service');
    const as = [Role.OWNER, owner.id, org, projectId] as const;
    const upload = { originalname: 'plan.txt', mimetype: 'text/plain', size: 4, buffer: Buffer.from('plan') };
    const folder = await files.createFolder(...as, 'Plans');
    const file = (await files.addProjectAttachment(...as, upload, null)) as { id: string };
    await files.uploadFileVersion(...as, file.id, upload);
    await files.moveProjectFile(...as, file.id, folder.id);
    await files.renameFolder(...as, folder.id, 'Old plans');
    await files.deleteFolder(...as, folder.id);
    await files.deleteProjectAttachment(...as, file.id);
  });

  it('personal preferences through their route', async () => {
    const { generateAccessToken } = await import('../utils/jwt');
    const token = generateAccessToken({ userId: staff.id, email: staff.email, orgId: org, role: Role.EMPLOYEE });
    const app = express();
    app.use(express.json());
    app.use('/preferences', (await import('../routes/preferences.routes')).default);
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    for (const startPage of ['tasks', 'calendar']) {
      const response = await fetch(`${base}/preferences`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ startPage }),
      });
      expect(response.status).toBe(200);
    }
  });

  it('support tickets: unreachable in this backend, so the role may only remove them', async () => {
    const routes = fs.readFileSync(path.join(__dirname, '../routes/index.ts'), 'utf8');
    const registered = fs.readFileSync(path.join(__dirname, '../config/database.ts'), 'utf8');
    expect(routes).not.toContain('support-ticket');
    expect(registered).not.toContain('SupportTicket');
    const rights = sql(
      database,
      `SELECT string_agg(a.privilege_type, ',' ORDER BY a.privilege_type) FROM pg_class c, aclexplode(c.relacl) a
        WHERE c.relname = 'support_tickets' AND a.grantee = '${connection.role}'::regrole`,
    );
    expect(rights).toBe('DELETE,SELECT');
  });

  it('runs every background job', async () => {
    const reminders = await import('../services/task-notifications.service');
    const notifications = await import('../services/notification.service');
    const statuses = await import('../services/task-status.service');
    const driveSync = await import('../services/design-drive-sync.service');
    const retention = await import('../services/design-retention.service');
    const liveScreens = await import('../services/workzen-live.service');
    await reminders.sendDeadlineReminders();
    await notifications.purgeOldNotifications();
    await statuses.ensureAssignedTaskStatus();
    expect(await driveSync.syncPendingDesigns()).toMatchObject({ failed: 0 });
    await retention.retentionReport();
    const previousCleanup = process.env.DESIGN_RETENTION_CLEANUP_ENABLED;
    try {
      process.env.DESIGN_RETENTION_CLEANUP_ENABLED = 'true'; // disposable fixture only; keep the production safety switch intact
      await expect(retention.runRetentionCleanup({ organizationId: org })).resolves.toMatchObject({ failed: 0 });
    } finally {
      if (previousCleanup === undefined) delete process.env.DESIGN_RETENTION_CLEANUP_ENABLED;
      else process.env.DESIGN_RETENTION_CLEANUP_ENABLED = previousCleanup;
    }
    await liveScreens.runLiveScreensMaintenance();
  });

  it('removes an account and then the whole organisation when their grace period ends', async () => {
    const deletion = await import('../services/deletion.service');
    sql(
      database,
      `INSERT INTO support_tickets ("organizationId", "createdBy", category, subject) VALUES ('${org}', ${owner.id}, 'OTHER', 'Synthetic');
       INSERT INTO support_ticket_messages ("ticketId", "senderId", message) SELECT id, ${owner.id}, 'Synthetic' FROM support_tickets`,
    );
    await deletion.scheduleUserDeletion(coManager.id, superAdmin.email);
    await deletion.cancelUserDeletion(coManager.id, superAdmin.email);
    await deletion.scheduleUserDeletion(coManager.id, superAdmin.email);
    await M.User.update({ deletionScheduledFor: new Date(0) }, { where: { id: coManager.id } });
    await deletion.purgeDueDeletions();
    expect(await M.User.findByPk(coManager.id)).toBeNull();

    await deletion.scheduleOrganizationDeletion(org, superAdmin.email);
    await M.Organization.update({ deletionScheduledFor: new Date(0) }, { where: { id: org } });
    await expect(deletion.purgeOrganization(org, superAdmin.email)).resolves.toEqual({ id: org });
    expect(await M.Organization.findByPk(org)).toBeNull();
    expect(sql(database, 'SELECT (SELECT COUNT(*) FROM support_tickets) + (SELECT COUNT(*) FROM support_ticket_messages)')).toBe('0');
  });

  it('used every write it was granted on these tables, so none of them is superfluous', () => {
    // Their writes are exercised, as the same role, by the design workflow suite and by the live-screens suite.
    const elsewhere = [
      'design_file_expirations', 'design_revision_subtasks', 'deliverable_version_annotations', 'notifications', 'project_members', 'project_statuses', 'projects',
      'task_activity_logs', 'task_attachments', 'task_comments', 'task_deliverable_versions', 'task_deliverables', 'task_integrations',
      'task_members', 'task_statuses', 'tasks', 'workzen_live_sessions', 'workzen_viewer_links',
    ];
    const granted = sql(
      database,
      `SELECT c.relname::text || ':' || p.r FROM pg_class c CROSS JOIN unnest(ARRAY['INSERT', 'UPDATE', 'DELETE']) p(r)
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND has_table_privilege('${connection.role}', c.oid, p.r) ORDER BY 1`,
    ).split('\n');
    const unused = granted.filter((right) => !connection.writes.has(right) && !elsewhere.includes(right.split(':')[0]));
    expect(unused).toEqual([]);
    expect(granted.filter((right) => !elsewhere.includes(right.split(':')[0])).length).toBeGreaterThan(100);
  });

  it('keeps its rights when the grants are applied again', () => {
    grantApplicationRole(database, { user: connection.role, password: '' });
    expect(runFile(database, '../database-role/04-verify-role.sql', [`app_role=${connection.role}`])).toMatchObject({ ok: true });
  });
});
