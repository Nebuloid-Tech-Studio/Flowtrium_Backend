import 'reflect-metadata';
import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import { Server } from 'http';
import { Sequelize } from 'sequelize';
import { Role as AppRole } from '../types';

// Opt-in: creates and removes an isolated local database; never syncs the application database.
const integration = process.env.ATTENDANCE_INTEGRATION === '1' ? describe : describe.skip;

integration('attendance API against PostgreSQL', () => {
  let admin: Sequelize;
  let db: Sequelize;
  let server: Server;
  let base: string;
  let created = false;
  const database = `flowtrium_attendance_test_${crypto.randomBytes(6).toString('hex')}`;
  const originalDatabase = process.env.DB_NAME;
  let staffToken: string;
  let ownerToken: string;
  let managerToken: string;
  let otherToken: string;
  let staffId: number;
  let orgId: string;
  let key: string;
  let secret: string;
  let agentId: string;
  let service: typeof import('../services/attendance.service');

  async function api(path: string, token: string, method = 'GET', body?: unknown, agent = false) {
    const response = await fetch(`${base}${path}`, { method, headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      ...(agent ? { 'X-Agent-Key': key, 'X-Agent-Secret': secret } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as any };
  }

  beforeAll(async () => {
    process.env.JWT_ACCESS_SECRET ||= 'attendance-integration-access-secret';
    process.env.JWT_REFRESH_SECRET ||= 'attendance-integration-refresh-secret';
    const { generateAccessToken } = await import('../utils/jwt');
    const host = process.env.DB_HOST || 'localhost';
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Attendance integration tests require a local PostgreSQL server');
    admin = new Sequelize({ dialect: 'postgres', host, port: Number(process.env.DB_PORT) || 5432,
      database: 'postgres', username: process.env.DB_USER || 'postgres', password: process.env.DB_PASSWORD || 'postgres', logging: false });
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    process.env.DB_NAME = database;
    db = (await import('../config/database')).default;
    try { await db.sync(); }
    catch (error) { throw new Error(`Attendance test database sync failed: ${(error as Error).message}`); }
    const { bootstrapData } = await import('../bootstrap');
    await bootstrapData();
    const { OrganizationSetting } = await import('../models/organization.model');
    const { User } = await import('../models/user.model');
    const { Role } = await import('../models/role.model');
    const org = await OrganizationSetting.create({ companyName: 'Attendance test', businessAddress: 'Test' });
    orgId = org.id;
    const other = await OrganizationSetting.create({ companyName: 'Other tenant', businessAddress: 'Test' });
    const makeUser = async (name: string, roleName: string, organizationId: string) => {
      const role = await Role.findOne({ where: { name: roleName, isSystem: true } });
      return User.create({ firstName: name, lastName: 'Test', name: `${name} Test`, phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`,
        email: `${name}@attendance.test`, organizationId, roleId: role!.id, status: 'ACTIVE' });
    };
    const owner = await makeUser('owner', 'Owner', org.id);
    const staff = await makeUser('staff', 'Employee', org.id);
    const manager = await makeUser('manager', 'Manager', org.id);
    const outsider = await makeUser('outsider', 'Owner', other.id);
    staffId = staff.id;
    const token = (user: typeof staff, role: AppRole) => generateAccessToken({ userId: user.id, email: user.email, orgId: user.organizationId, role });
    ownerToken = token(owner, AppRole.OWNER);
    staffToken = token(staff, AppRole.EMPLOYEE);
    managerToken = token(manager, AppRole.MANAGER);
    otherToken = token(outsider, AppRole.OWNER);
    const app = express();
    app.use(express.json());
    app.use('/attendance', (await import('../routes/attendance.routes')).default);
    app.use('/device-agents', (await import('../routes/device-agent.routes')).default);
    app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ message: err.message });
    });
    server = await new Promise<Server>((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    service = await import('../services/attendance.service');
  }, 120000);

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (db) await db.close();
    if (created && /^flowtrium_attendance_test_[a-f0-9]{12}$/.test(database)) await admin.query(`DROP DATABASE "${database}"`);
    if (admin) await admin.close();
    if (originalDatabase === undefined) delete process.env.DB_NAME;
    else process.env.DB_NAME = originalDatabase;
  }, 30000);

  it('requires login and management permission to register devices', async () => {
    expect((await api('/device-agents', '', 'POST', { name: 'Laptop', deviceType: 'DESKTOP' })).status).toBe(401);
    expect((await api('/device-agents', staffToken, 'POST', { name: 'Laptop', deviceType: 'DESKTOP' })).status).toBe(403);
    const result = await api('/device-agents', ownerToken, 'POST', { name: 'Laptop', deviceType: 'DESKTOP' });
    expect(result.status).toBe(201);
    ({ agentKey: key, agentSecret: secret, id: agentId } = result.body.data);
    expect(secret).toMatch(/^ag_s_/);
    expect(result.body.data.agentSecretHash).toBeUndefined();
    const list = await api('/device-agents', ownerToken);
    expect(JSON.stringify(list.body)).not.toContain(secret);
    expect(list.body.data[0].agentSecretHash).toBeUndefined();
    const { DeviceAgent } = await import('../models/device-agent.model');
    expect((await DeviceAgent.findByPk(agentId))!.agentSecretHash).not.toBe(secret);
  });

  it('rejects browser-only and cross-tenant writes and staff team access', async () => {
    const input = { checkInRequestId: crypto.randomUUID() };
    expect((await api('/attendance/check-in', staffToken, 'POST', input)).status).toBe(401);
    expect((await api('/attendance/check-in', otherToken, 'POST', input, true)).status).toBe(401);
    expect((await api('/attendance/sessions', staffToken)).status).toBe(403);
    expect((await api(`/device-agents/${agentId}`, otherToken, 'PATCH', { isActive: false })).status).toBe(404);
  });

  it('deduplicates concurrent check-ins and detects changed retry payloads', async () => {
    const input = { workMode: 'WFO', checkInRequestId: crypto.randomUUID() };
    const results = await Promise.all([api('/attendance/check-in', staffToken, 'POST', input, true), api('/attendance/check-in', staffToken, 'POST', input, true)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(new Set(results.map((r) => r.body.data.session.id)).size).toBe(1);
    expect(results.map((r) => r.body.data.replayed).sort()).toEqual([false, true]);
    expect((await api('/attendance/check-in', staffToken, 'POST', { ...input, workMode: 'WFH' }, true)).status).toBe(409);
    const own = await api('/attendance/my-sessions?employeeId=999999', staffToken);
    expect(own.body.data.sessions).toHaveLength(1);
    expect(own.body.data.sessions[0].employeeId).toBe(staffId);
    const team = await api('/attendance/sessions', managerToken);
    expect(team.body.data.sessions).toHaveLength(1);
    expect((await api('/attendance/sessions', otherToken)).body.data.sessions).toHaveLength(0);
  });

  it('serializes breaks, auto-closes open breaks and safely handles delayed checkout', async () => {
    const initial = (await api('/attendance/current', staffToken)).body.data;
    const results = await Promise.all([api('/attendance/break/start', staffToken, 'POST', { sessionId: initial.id }, true), api('/attendance/break/start', staffToken, 'POST', { sessionId: initial.id }, true)]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect((await api('/attendance/current', staffToken)).body.data.breaks).toHaveLength(1);
    const next = await api('/attendance/check-in', staffToken, 'POST', { workMode: 'WFH', checkInRequestId: crypto.randomUUID() }, true);
    expect(next.body.data.autoClosedSessionId).toBe(initial.id);
    const history = await api('/attendance/my-sessions', staffToken);
    const closed = history.body.data.sessions.find((s: any) => s.id === initial.id);
    expect(closed.endedAt).toBeTruthy();
    expect(closed.breaks[0].endedAt).toBe(closed.endedAt);
    expect((await api('/attendance/check-out', staffToken, 'POST', { sessionId: initial.id }, true)).status).toBe(200);
    expect((await api('/attendance/current', staffToken)).body.data.id).toBe(next.body.data.session.id);
    expect((await api('/attendance/check-out', staffToken, 'POST', {}, true)).status).toBe(422);
    const summary = await api('/attendance/summary', managerToken);
    expect(summary.body.data.employees[0].sessionCount).toBe(2);
  });

  it('rejects invalid filters and scopes employee summaries', async () => {
    expect((await api('/attendance/my-sessions?page=-1', staffToken)).status).toBe(422);
    expect((await api('/attendance/my-sessions?from=2026-02-30&to=2026-03-02', staffToken)).status).toBe(400);
    expect((await api('/attendance/my-summary?employeeId=99999', staffToken)).body.data.employees[0].employeeId).toBe(staffId);
  });

  it('targets break retries and checkouts without touching newer work', async () => {
    const current = (await api('/attendance/current', staffToken)).body.data;
    const started = await api('/attendance/break/start', staffToken, 'POST', { sessionId: current.id, reason: 'Lunch' }, true);
    const firstBreakId = started.body.data.breaks[0].id;
    expect((await api('/attendance/break/end', staffToken, 'POST', { sessionId: current.id, breakId: firstBreakId }, true)).status).toBe(200);
    const second = await api('/attendance/break/start', staffToken, 'POST', { sessionId: current.id }, true);
    expect(second.body.data.breaks).toHaveLength(2);
    await api('/attendance/break/end', staffToken, 'POST', { sessionId: current.id, breakId: firstBreakId }, true);
    expect((await api('/attendance/current', staffToken)).body.data.status).toBe('ON_BREAK');
    const managerSession = await api('/attendance/check-in', managerToken, 'POST', { checkInRequestId: crypto.randomUUID(), employeeId: staffId }, true);
    expect(managerSession.body.data.session.employeeId).not.toBe(staffId);
    expect((await api('/attendance/check-out', staffToken, 'POST', { sessionId: managerSession.body.data.session.id }, true)).status).toBe(404);
    await api('/attendance/check-out', staffToken, 'POST', { sessionId: current.id }, true);
    expect((await api('/attendance/current', staffToken)).body.data).toBeNull();
    expect((await api('/attendance/check-out', staffToken, 'POST', { sessionId: current.id }, true)).status).toBe(200);
  });

  it('deactivates and permanently revokes credentials without losing session attribution', async () => {
    expect((await api(`/device-agents/${agentId}`, managerToken, 'PATCH', { isActive: false })).status).toBe(200);
    expect((await api('/attendance/check-in', staffToken, 'POST', { checkInRequestId: crypto.randomUUID() }, true)).status).toBe(401);
    await api(`/device-agents/${agentId}`, managerToken, 'PATCH', { isActive: true });
    expect((await api(`/device-agents/${agentId}`, managerToken, 'DELETE')).status).toBe(403);
    expect((await api(`/device-agents/${agentId}`, ownerToken, 'DELETE')).status).toBe(200);
    expect((await api(`/device-agents/${agentId}`, ownerToken, 'PATCH', { isActive: true })).status).toBe(409);
    expect((await api('/attendance/check-in', staffToken, 'POST', { checkInRequestId: crypto.randomUUID() }, true)).status).toBe(401);
    const history = await service.listSessions(orgId, { employeeId: staffId });
    expect(history.sessions.every((s) => s.agent?.id === agentId)).toBe(true);
  });

  it('honors attendance permission overrides and cascades personal records on deletion', async () => {
    const { Permission } = await import('../models/permission.model');
    const { UserPermissionOverride } = await import('../models/permission-override.model');
    const { AccessLevel } = await import('../types');
    const permission = await Permission.findOne({ where: { key: 'VIEW_ATTENDANCE' } });
    await UserPermissionOverride.create({ organizationId: orgId, userId: staffId, permissionId: permission!.id, accessLevel: AccessLevel.NONE });
    expect((await api('/attendance/my-sessions', staffToken)).status).toBe(403);
    const { User } = await import('../models/user.model');
    const { DeviceAgent } = await import('../models/device-agent.model');
    const { AttendanceSession } = await import('../models/attendance-session.model');
    const { AttendanceBreak } = await import('../models/attendance-break.model');
    const registered = (await DeviceAgent.findByPk(agentId))!;
    const sessionIds = (await AttendanceSession.findAll({ where: { employeeId: staffId } })).map((row) => row.id);
    expect(sessionIds.length).toBeGreaterThan(0);
    await User.destroy({ where: { id: registered.registeredBy! } });
    expect((await DeviceAgent.findByPk(agentId))!.registeredBy).toBeNull();
    await User.destroy({ where: { id: staffId } });
    expect(await AttendanceSession.count({ where: { employeeId: staffId } })).toBe(0);
    expect(await AttendanceBreak.count({ where: { sessionId: sessionIds } })).toBe(0);
    expect(await DeviceAgent.findByPk(agentId)).not.toBeNull();
  });
});
