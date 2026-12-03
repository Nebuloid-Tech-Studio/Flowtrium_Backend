import 'reflect-metadata';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express from 'express';
import { Server } from 'http';
import { Sequelize } from 'sequelize';
import { Role as AppRole } from '../types';
import { RestrictedConnection, connectRestricted } from './helpers/canonical-lineage';

// UNTESTED until CI runs it. Opt-in: needs WORKZEN_LIVE_DB_TESTS=1 and a LOCAL PostgreSQL server. It creates and removes
// an isolated database and never syncs the application database. No .env file is loaded and no application startup
// module (app.ts) is imported. WorkZen is replaced by an in-memory fake that implements the live-screen contract from
// WorkZen's INTEGRATION_LIVE_SCREENS.md (feature/flowtrium-live-screens @ 5007799). Synthetic data only.
const live = process.env.WORKZEN_LIVE_DB_TESTS === '1' ? describe : describe.skip;

jest.setTimeout(120_000);

const BASE = 'https://api.workzen.example.test/api/v1';
const TICKET = 'tkt_SECRET_TICKET_0001';
const NONCE = 'NONCE_SECRET_0001';
const WORKZEN_MESSAGE = 'WORKZEN_MESSAGE_SECRET_Priya_Sharma';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function workzenError(status: number, code: string): Response {
  return jsonResponse({ error: { code, message: WORKZEN_MESSAGE }, requestId: 'rid-fake' }, status);
}

interface FakeRequest { id: string; token: string; externalUserId: string; challenge: string; approved: boolean; consumed: boolean }
interface FakeSession { id: string; token: string; owner: string; employee: string; status: string; confirmed: boolean }
interface FakeCall { method: string; path: string; token: string | null; body: unknown }

/** A tiny WorkZen. It enforces the documented rules, so the tests exercise Flowtrium against the contract. */
class FakeWorkzen {
  calls: FakeCall[] = [];
  down = false;
  failWith: { status: number; code: string } | null = null;
  employees: Array<{ externalEmployeeId: string; displayName: string; availability: string }> = [];
  /**
   * WorkZen's own employee mappings, per access token (one token = one connection). WorkZen is the authority on who is
   * mapped; Flowtrium's local workzen_employee_mappings table is never written in production.
   */
  mappings: Array<{ token: string; externalEmployeeId: string; status: string }> = [];
  /** Fails only the employees (mapping) endpoint. */
  employeesFailWith: { status: number; code: string } | null = null;
  stopFailWith: { status: number; code: string } | null = null;
  indicatorConfirmed = false;
  startedAtOverride: string | null = null;
  verifiers: string[] = [];
  private links = new Map<string, string>();
  private requests = new Map<string, FakeRequest>();
  sessions = new Map<string, FakeSession>();
  private counter = 0;
  /** WorkZen's link lease. A lapsed lease ends the link's sessions and blocks new live calls until a renewal. */
  readonly leaseMs = 45_000;
  private leases = new Map<string, number>();
  renewFailWith: { status: number; code: string } | null = null;

  /** Moves WorkZen's clock forward, as if that much time passed without a renewal. */
  advance(ms: number): void {
    for (const key of [...this.leases.keys()]) this.leases.set(key, (this.leases.get(key) as number) - ms);
    for (const s of this.sessions.values()) {
      if (s.status === 'ACTIVE' && this.leaseLapsed(`${s.token}|${s.owner}`)) s.status = 'ENDED';
    }
  }

  leaseLapsed(key: string): boolean {
    return (this.leases.get(key) ?? 0) <= Date.now();
  }

  reset(): void {
    this.renewFailWith = null;
    this.leases.clear();
    this.calls = [];
    this.down = false;
    this.failWith = null;
    this.employees = [];
    this.mappings = [];
    this.employeesFailWith = null;
    this.stopFailWith = null;
    this.indicatorConfirmed = false;
    this.startedAtOverride = null;
    this.verifiers = [];
    this.counter = 0;
    this.links.clear();
    this.requests.clear();
    this.sessions.clear();
  }

  /** Sets (or replaces) a mapping at WorkZen for the connection behind this access token. */
  map(token: string, externalEmployeeId: number | string, status = 'ACTIVE'): void {
    const key = String(externalEmployeeId);
    this.mappings = this.mappings.filter((m) => !(m.token === token && m.externalEmployeeId === key));
    this.mappings.push({ token, externalEmployeeId: key, status });
  }

  /** Removes a mapping at WorkZen entirely. */
  unmap(token: string, externalEmployeeId: number | string): void {
    const key = String(externalEmployeeId);
    this.mappings = this.mappings.filter((m) => !(m.token === token && m.externalEmployeeId === key));
  }

  approveLatest(): void {
    const all = [...this.requests.values()];
    all[all.length - 1].approved = true;
  }

  isLinked(token: string, externalUserId: string): boolean {
    return this.links.has(`${token}|${externalUserId}`);
  }

  callsTo(method: string, pathPart: string): FakeCall[] {
    return this.calls.filter((c) => c.method === method && c.path.includes(pathPart));
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const p = url.pathname.replace('/api/v1', '');
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const token = headers.Authorization ? headers.Authorization.replace('Bearer ', '') : null;
    let body: unknown = null;
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body); } catch { body = Object.fromEntries(new URLSearchParams(init.body)); }
    }
    this.calls.push({ method, path: p + url.search.replace(/externalUserId=[^&]*/, 'externalUserId=*'), token, body });
    if (this.down) throw new TypeError('fetch failed');

    if (p === '/integrations/oauth/revoke') return jsonResponse({ data: { revoked: true } });
    if (!token || !['at-A', 'at-B'].includes(token)) return workzenError(401, 'INTEGRATION_TOKEN_INVALID');
    if (this.failWith && p.startsWith('/integration/v1/') && p !== '/integration/v1/employees') return workzenError(this.failWith.status, this.failWith.code);

    const userParam = url.searchParams.get('externalUserId');
    const bodyUser = (body as { externalUserId?: string } | null)?.externalUserId ?? null;
    const requireLink = (user: string | null): Response | null => {
      if (!user || !this.links.has(`${token}|${user}`)) return workzenError(403, 'VIEWER_LINK_REQUIRED');
      return this.leaseLapsed(`${token}|${user}`) ? workzenError(403, 'VIEWER_LINK_LEASE_EXPIRED') : null;
    };

    if (method === 'POST' && p === '/integration/v1/viewer-links/requests') {
      const b = body as { externalUserId: string; codeChallenge: string };
      const id = `req-${++this.counter}`;
      this.requests.set(id, { id, token, externalUserId: b.externalUserId, challenge: b.codeChallenge, approved: false, consumed: false });
      return jsonResponse({
        data: { requestId: id, approvalUrl: `${BASE}/integrations/viewer-links/approve?request=${id}#n=${NONCE}`, expiresAt: new Date(Date.now() + 600_000).toISOString() },
      }, 201);
    }
    const complete = /^\/integration\/v1\/viewer-links\/requests\/([^/]+)\/complete$/.exec(p);
    if (method === 'POST' && complete) {
      const request = this.requests.get(decodeURIComponent(complete[1]));
      if (!request || request.token !== token) return workzenError(404, 'VIEWER_LINK_REQUEST_NOT_FOUND');
      const verifier = (body as { codeVerifier: string }).codeVerifier;
      this.verifiers.push(verifier);
      if (crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url') !== request.challenge) return workzenError(400, 'INVALID_CODE_VERIFIER');
      if (request.consumed) return workzenError(410, 'VIEWER_LINK_REQUEST_USED');
      if (!request.approved) return workzenError(409, 'VIEWER_LINK_NOT_APPROVED');
      request.consumed = true;
      this.links.set(`${token}|${request.externalUserId}`, `link-${request.id}`);
      this.leases.set(`${token}|${request.externalUserId}`, Date.now() + this.leaseMs);
      return jsonResponse({ data: { id: `link-${request.id}`, externalUserId: request.externalUserId, externalUserLabel: 'Owner', status: 'ACTIVE', linkedAt: new Date().toISOString(), revokedAt: null, workzenUser: { id: 'wz-user-1', name: 'Priya' } } });
    }
    const renew = /^\/integration\/v1\/viewer-links\/users\/([^/]+)\/renew$/.exec(p);
    if (method === 'POST' && renew) {
      const user = decodeURIComponent(renew[1]);
      if (this.renewFailWith) return workzenError(this.renewFailWith.status, this.renewFailWith.code);
      if (!this.links.has(`${token}|${user}`)) return workzenError(403, 'VIEWER_LINK_REQUIRED');
      this.leases.set(`${token}|${user}`, Date.now() + this.leaseMs);
      return jsonResponse({ data: { leaseExpiresAt: new Date(Date.now() + this.leaseMs).toISOString(), leaseSeconds: this.leaseMs / 1000 } });
    }
    const linkUser = /^\/integration\/v1\/viewer-links\/users\/([^/]+)$/.exec(p);
    if (linkUser) {
      const user = decodeURIComponent(linkUser[1]);
      const key = `${token}|${user}`;
      if (method === 'GET') {
        const linked = this.links.has(key);
        return jsonResponse({ data: { linked, link: linked ? { id: this.links.get(key), externalUserId: user, externalUserLabel: 'Owner', status: 'ACTIVE', linkedAt: new Date().toISOString(), revokedAt: null, workzenUser: null } : null } });
      }
      if (method === 'DELETE') {
        const had = this.links.delete(key);
        this.leases.delete(key);
        for (const s of this.sessions.values()) if (s.owner === user && s.token === token) s.status = 'ENDED';
        return jsonResponse({ data: { revoked: had } });
      }
    }

    // WorkZen's employee mappings, scoped to the connection behind the token, paged like the real endpoint (max 100).
    if (method === 'GET' && p === '/integration/v1/employees') {
      if (this.employeesFailWith) return workzenError(this.employeesFailWith.status, this.employeesFailWith.code);
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1));
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 20)));
      const only = url.searchParams.get('externalEmployeeId');
      const rows = this.mappings.filter((m) => m.token === token && (only === null || m.externalEmployeeId === only));
      const at = new Date().toISOString();
      return jsonResponse({
        data: rows.slice((page - 1) * limit, page * limit).map((m) => ({
          id: `map-${m.token}-${m.externalEmployeeId}`,
          connectionId: `wz-conn-${m.token}`,
          externalEmployeeId: m.externalEmployeeId,
          externalEmployeeEmail: null,
          status: m.status,
          matchMethod: 'MANUAL',
          conflictReason: null,
          employee: { id: `wz-emp-${m.externalEmployeeId}`, name: 'Employee', email: 'employee@workzen.example.test' },
          resolvedAt: at,
          createdAt: at,
          updatedAt: at,
        })),
        meta: { page, limit, total: rows.length, totalPages: Math.ceil(rows.length / limit) },
      });
    }

    if (method === 'GET' && p === '/integration/v1/screen-live/employees') {
      return requireLink(userParam) ?? jsonResponse({ data: this.employees });
    }
    if (method === 'POST' && p === '/integration/v1/screen-live/sessions') {
      const refused = requireLink(bodyUser);
      if (refused) return refused;
      const employee = (body as { externalEmployeeId: string }).externalEmployeeId;
      if (!this.employees.some((e) => e.externalEmployeeId === employee)) return workzenError(404, 'EMPLOYEE_NOT_MAPPED');
      const existing = [...this.sessions.values()].find((s) => s.employee === employee && s.status === 'ACTIVE');
      if (existing && existing.owner === bodyUser) return jsonResponse({ data: { session: this.view(existing), reused: true, delivery: { agentOnline: true, delivered: true } } }, 200);
      if (existing) return workzenError(409, 'SCREEN_LIVE_SESSION_IN_USE');
      const s: FakeSession = { id: crypto.randomUUID(), token, owner: bodyUser as string, employee, status: 'ACTIVE', confirmed: false };
      this.sessions.set(s.id, s);
      return jsonResponse({ data: { session: this.view(s), reused: false, delivery: { agentOnline: true, delivered: true } } }, 201);
    }
    const sessionPath = /^\/integration\/v1\/screen-live\/sessions\/([^/]+)(?:\/(viewer-tickets|stop))?$/.exec(p);
    if (sessionPath) {
      const s = this.sessions.get(sessionPath[1]);
      const user = method === 'GET' ? userParam : bodyUser;
      const refused = requireLink(user);
      if (refused) return refused;
      if (!s || s.token !== token || s.owner !== user) return workzenError(404, 'SCREEN_LIVE_SESSION_NOT_FOUND');
      if (method === 'GET' && !sessionPath[2]) return jsonResponse({ data: this.view(s) });
      if (method === 'POST' && sessionPath[2] === 'viewer-tickets') {
        if (s.status !== 'ACTIVE') return workzenError(409, 'SCREEN_LIVE_SESSION_NOT_ACTIVE');
        if (!this.indicatorConfirmed) return workzenError(409, 'SCREEN_LIVE_INDICATOR_NOT_CONFIRMED');
        return jsonResponse({ data: { ticket: TICKET, expiresAt: new Date(Date.now() + 60_000).toISOString(), websocketPath: '/api/v1/ws/screen-live', viewerId: 'viewer-1' } }, 201);
      }
      if (method === 'POST' && sessionPath[2] === 'stop') {
        if (this.stopFailWith) return workzenError(this.stopFailWith.status, this.stopFailWith.code);
        const was = s.status === 'ACTIVE';
        s.status = 'ENDED';
        return jsonResponse({ data: { session: this.view(s), stopped: was } });
      }
    }
    return workzenError(404, 'NOT_FOUND');
  };

  private view(s: FakeSession) {
    return {
      id: s.id,
      status: s.status,
      externalEmployeeId: s.employee,
      startedAt: this.startedAtOverride ?? new Date().toISOString(),
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      endedAt: s.status === 'ENDED' ? new Date().toISOString() : null,
      terminationReason: s.status === 'ENDED' ? 'VIEWER_STOPPED' : null,
      indicator: { required: true, confirmed: this.indicatorConfirmed, confirmedAt: this.indicatorConfirmed ? new Date().toISOString() : null },
    };
  }
}

live('WorkZen live screens against PostgreSQL (fake WorkZen)', () => {
  const fake = new FakeWorkzen();
  const realFetch = global.fetch;
  const database = `flowtrium_live_test_${crypto.randomBytes(6).toString('hex')}`;
  const originalEnv = { ...process.env };
  let admin: Sequelize;
  let db: Sequelize;
  /** Opt-in with WORKZEN_LIVE_RESTRICTED_ROLE=1: the same suite, with every service connected as the restricted production role. */
  let restricted: RestrictedConnection | null = null;
  let server: Server;
  let base: string;
  let created = false;

  // Models and helpers, imported after the environment is set.
  let M: {
    User: typeof import('../models/user.model').User;
    Role: typeof import('../models/role.model').Role;
    WorkzenConnection: typeof import('../models/workzen-connection.model').WorkzenConnection;
    WorkzenEmployeeMapping: typeof import('../models/workzen-employee-mapping.model').WorkzenEmployeeMapping;
    WorkzenViewerLink: typeof import('../models/workzen-viewer-link.model').WorkzenViewerLink;
    WorkzenLiveSession: typeof import('../models/workzen-live-session.model').WorkzenLiveSession;
    OrganizationEntitlement: typeof import('../models/organization-entitlement.model').OrganizationEntitlement;
  };
  let service: typeof import('../services/workzen-live.service');
  let connectionService: typeof import('../services/workzen-connection.service');
  let jobs: typeof import('../jobs/workzen-live-screens.job');
  let adminService: typeof import('../services/admin.service');
  let secrets: typeof import('../utils/workzen-secrets');
  let signToken: (userId: number, email: string, orgId: string, role: AppRole) => string;

  let orgA = '';
  let orgB = '';
  const ids = { ownerA: 0, owner2A: 0, managerA: 0, employeeA: 0, mappedA: 0, unmappedA: 0, ownerB: 0, mappedB: 0 };
  let employeeRoleId = 0;
  let ownerRoleId = 0;
  const tokens = { ownerA: '', owner2A: '', managerA: '', employeeA: '', ownerB: '', superAdmin: '' };
  const logged: string[] = [];
  const spies: jest.SpyInstance[] = [];

  async function api(route: string, token: string | null, method = 'GET', body?: unknown) {
    const response = await realFetch(`${base}/organization/workzen/live-screens${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: parsed, text, headers: response.headers };
  }

  async function seedConnection(orgId: string, access: string, scopes = 'attendance:read employees:read screens:live') {
    await M.WorkzenConnection.destroy({ where: { organizationId: orgId } });
    return M.WorkzenConnection.create({
      organizationId: orgId,
      status: 'CONNECTED',
      scopes,
      workzenOrganizationId: `wz-${orgId.slice(0, 6)}`,
      workzenOrganizationName: 'WorkZen Org',
      encryptedCredentials: secrets.encryptWorkzenSecret(JSON.stringify({ accessToken: access, refreshToken: `rt-${access}`, scope: scopes })),
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      connectedAt: new Date(),
    });
  }

  /** Maps a Flowtrium user at WorkZen (the authority) for the connection behind that access token. Nothing local. */
  function mapAtWorkzen(access: string, userId: number, status = 'ACTIVE') {
    fake.map(access, userId, status);
  }

  async function setEntitlement(orgId: string, status: 'ENABLED' | 'DISABLED') {
    const [row] = await M.OrganizationEntitlement.findOrCreate({ where: { organizationId: orgId, feature: 'WORKZEN' }, defaults: { organizationId: orgId, feature: 'WORKZEN', status } });
    await row.update({ status });
  }

  async function setLiveEntitlement(orgId: string, status: 'ENABLED' | 'DISABLED') {
    const [row] = await M.OrganizationEntitlement.findOrCreate({ where: { organizationId: orgId, feature: 'WORKZEN_LIVE_SCREENS' }, defaults: { organizationId: orgId, feature: 'WORKZEN_LIVE_SCREENS', status } });
    await row.update({ status });
  }

  async function adminLiveAccess(orgId: string, enabled: boolean, token = tokens.superAdmin) {
    const response = await realFetch(`${base}/admin/organizations/${orgId}/entitlements/WORKZEN_LIVE_SCREENS`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ enabled }),
    });
    return { status: response.status, body: await response.json() as any };
  }

  let connectionA: InstanceType<typeof M.WorkzenConnection>;
  let connectionB: InstanceType<typeof M.WorkzenConnection>;

  async function linkOwner(token = tokens.ownerA) {
    const requested = await api('/link', token, 'POST', {});
    expect(requested.status).toBe(201);
    fake.approveLatest();
    const done = await api('/link/complete', token, 'POST', {});
    expect(done.status).toBe(200);
    return done;
  }

  async function startFor(employeeId: number, token = tokens.ownerA) {
    return api('/sessions', token, 'POST', { employeeId });
  }

  beforeAll(async () => {
    process.env = {
      ...originalEnv,
      JWT_ACCESS_SECRET: 'live-db-access-secret',
      JWT_REFRESH_SECRET: 'live-db-refresh-secret',
      WORKZEN_API_BASE_URL: BASE,
      WORKZEN_AUTHORIZE_URL: `${BASE}/integrations/oauth/authorize`,
      WORKZEN_TOKEN_URL: `${BASE}/integrations/oauth/token`,
      WORKZEN_CLIENT_ID: 'wzc_test_client_id',
      WORKZEN_CLIENT_SECRET: 'test-client-secret-value-0000',
      WORKZEN_CALLBACK_URL: 'https://flowtrium.example.test/api/organization/workzen/callback',
      WORKZEN_ENCRYPTION_KEY: 'b'.repeat(64),
      WORKZEN_LIVE_SCREENS_ENABLED: 'true',
      SUPERADMIN_EMAIL: 'superadmin@live.test',
    };
    delete process.env.WORKZEN_TRACKING_GLOBAL_ENABLED;
    const host = process.env.DB_HOST || 'localhost';
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('These tests require a local PostgreSQL server');
    admin = new Sequelize({ dialect: 'postgres', host, port: Number(process.env.DB_PORT) || 5432, database: 'postgres', username: process.env.DB_USER || 'postgres', password: process.env.DB_PASSWORD || 'postgres', logging: false });
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    process.env.DB_NAME = database;
    db = (await import('../config/database')).default;
    await db.sync();
    if (process.env.WORKZEN_LIVE_RESTRICTED_ROLE === '1') {
      restricted = await connectRestricted(database, db);
      db = restricted.db;
    }
    const { bootstrapData } = await import('../bootstrap');
    await bootstrapData();

    const { OrganizationSetting } = await import('../models/organization.model');
    M = {
      User: (await import('../models/user.model')).User,
      Role: (await import('../models/role.model')).Role,
      WorkzenConnection: (await import('../models/workzen-connection.model')).WorkzenConnection,
      WorkzenEmployeeMapping: (await import('../models/workzen-employee-mapping.model')).WorkzenEmployeeMapping,
      WorkzenViewerLink: (await import('../models/workzen-viewer-link.model')).WorkzenViewerLink,
      WorkzenLiveSession: (await import('../models/workzen-live-session.model')).WorkzenLiveSession,
      OrganizationEntitlement: (await import('../models/organization-entitlement.model')).OrganizationEntitlement,
    };
    secrets = await import('../utils/workzen-secrets');
    service = await import('../services/workzen-live.service');
    connectionService = await import('../services/workzen-connection.service');
    jobs = await import('../jobs/workzen-live-screens.job');
    adminService = await import('../services/admin.service');
    const { generateAccessToken } = await import('../utils/jwt');
    signToken = (userId, email, orgId, role) => generateAccessToken({ userId, email, orgId, role });

    const roleId = async (name: string) => (await M.Role.findOne({ where: { name, isSystem: true } }))!.id;
    ownerRoleId = await roleId('Owner');
    employeeRoleId = await roleId('Employee');
    const managerRoleId = await roleId('Manager');
    const superAdminRoleId = await roleId('SuperAdmin');
    const a = await OrganizationSetting.create({ companyName: 'Tenant A', businessAddress: 'Test' });
    const b = await OrganizationSetting.create({ companyName: 'Tenant B', businessAddress: 'Test' });
    orgA = a.id;
    orgB = b.id;
    const makeUser = (label: string, orgId: string, role: number) =>
      M.User.create({ firstName: label, lastName: 'Test', name: `${label} Test`, phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`, email: `${label}@live.test`, organizationId: orgId, roleId: role, status: 'ACTIVE' });
    const ownerA = await makeUser('ownerA', orgA, ownerRoleId);
    const owner2A = await makeUser('owner2A', orgA, ownerRoleId);
    const managerA = await makeUser('managerA', orgA, managerRoleId);
    const employeeA = await makeUser('employeeA', orgA, employeeRoleId);
    const mappedA = await makeUser('mappedA', orgA, employeeRoleId);
    const unmappedA = await makeUser('unmappedA', orgA, employeeRoleId);
    const ownerB = await makeUser('ownerB', orgB, ownerRoleId);
    const mappedB = await makeUser('mappedB', orgB, employeeRoleId);
    const superAdmin = await makeUser('superadmin', orgA, superAdminRoleId);
    Object.assign(ids, { ownerA: ownerA.id, owner2A: owner2A.id, managerA: managerA.id, employeeA: employeeA.id, mappedA: mappedA.id, unmappedA: unmappedA.id, ownerB: ownerB.id, mappedB: mappedB.id });
    tokens.ownerA = signToken(ownerA.id, ownerA.email, orgA, AppRole.OWNER);
    tokens.owner2A = signToken(owner2A.id, owner2A.email, orgA, AppRole.OWNER);
    tokens.managerA = signToken(managerA.id, managerA.email, orgA, AppRole.MANAGER);
    tokens.employeeA = signToken(employeeA.id, employeeA.email, orgA, AppRole.EMPLOYEE);
    tokens.ownerB = signToken(ownerB.id, ownerB.email, orgB, AppRole.OWNER);
    tokens.superAdmin = signToken(superAdmin.id, superAdmin.email, orgA, AppRole.SUPER_ADMIN);

    const migration = fs.readFileSync(path.join(process.cwd(), 'migrations/add-workzen-live-screens-entitlement.sql'), 'utf8');
    await db.query(migration);
    await db.query(migration);
    expect((await M.OrganizationEntitlement.findOne({ where: { organizationId: orgA, feature: 'WORKZEN_LIVE_SCREENS' } }))?.status).toBe('DISABLED');

    const app = express();
    app.use(express.json());
    app.use('/organization/workzen/live-screens', (await import('../routes/workzen-live.routes')).default);
    app.use('/admin', (await import('../routes/admin.routes')).default);
    app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ message: 'internal error' });
    });
    server = await new Promise<Server>((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    process.env = originalEnv;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (db) await db.close();
    if (created && /^flowtrium_live_test_[a-f0-9]{12}$/.test(database)) await admin.query(`DROP DATABASE "${database}"`);
    if (restricted) await admin.query(`DROP ROLE IF EXISTS "${restricted.role}"`);
    if (admin) await admin.close();
  });

  beforeEach(async () => {
    fake.reset();
    global.fetch = ((input: string | URL | Request, init?: RequestInit) =>
      String(input).startsWith(BASE) ? fake.fetch(input, init) : realFetch(input, init)) as typeof fetch;
    process.env.WORKZEN_LIVE_SCREENS_ENABLED = 'true';
    delete process.env.WORKZEN_TRACKING_GLOBAL_ENABLED;

    await M.WorkzenLiveSession.destroy({ where: {} });
    await M.WorkzenViewerLink.destroy({ where: {} });
    // The local table stays empty: production never writes it, and mapping must not depend on it.
    await M.WorkzenEmployeeMapping.destroy({ where: {} });
    await M.User.update({ roleId: ownerRoleId, status: 'ACTIVE' }, { where: { id: [ids.ownerA, ids.owner2A, ids.ownerB] } });
    await setEntitlement(orgA, 'ENABLED');
    await setEntitlement(orgB, 'ENABLED');
    await setLiveEntitlement(orgA, 'ENABLED');
    await setLiveEntitlement(orgB, 'ENABLED');
    connectionA = await seedConnection(orgA, 'at-A');
    connectionB = await seedConnection(orgB, 'at-B');
    mapAtWorkzen('at-A', ids.mappedA);
    mapAtWorkzen('at-B', ids.mappedB);
    fake.employees = [
      { externalEmployeeId: String(ids.mappedA), displayName: 'Asha', availability: 'AVAILABLE' },
      { externalEmployeeId: String(ids.unmappedA), displayName: 'Unmapped', availability: 'AVAILABLE' },
      { externalEmployeeId: String(ids.mappedB), displayName: 'Other tenant', availability: 'AVAILABLE' },
      { externalEmployeeId: '999999', displayName: 'Nobody', availability: 'AVAILABLE' },
    ];

    logged.length = 0;
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      spies.push(jest.spyOn(console, method).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
    }
  });

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    expect(restricted?.denied ?? []).toEqual([]);
    // Nothing secret may ever be logged: not a ticket, an approval nonce, a verifier, or a WorkZen token or message.
    const everything = logged.join('\n');
    for (const secret of [TICKET, NONCE, 'at-A', 'at-B', 'rt-at-A', WORKZEN_MESSAGE, ...fake.verifiers]) {
      expect(everything).not.toContain(secret);
    }
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('feature access', () => {
    it('defaults to denied, grants only the selected organization through Super Admin, and leaves Tracking unchanged', async () => {
      await M.OrganizationEntitlement.destroy({ where: { feature: 'WORKZEN_LIVE_SCREENS' } });
      const tracking = await import('../services/tracking-access.service');
      expect((await tracking.getTrackingAccess(orgA, AppRole.OWNER)).effective).toBe(true);
      expect((await api('/status', tokens.ownerA)).body.code).toBe('LIVE_SCREENS_DISABLED');
      expect((await api('/sessions', tokens.ownerA, 'POST', { employeeId: ids.mappedA })).body.code).toBe('LIVE_SCREENS_DISABLED');
      expect((await adminLiveAccess(orgA, true, tokens.ownerA)).status).toBe(403);
      expect((await adminLiveAccess(orgA, true)).status).toBe(200);
      expect((await api('/status', tokens.ownerA)).status).toBe(200);
      expect((await api('/status', tokens.ownerB)).body.code).toBe('LIVE_SCREENS_DISABLED');
      expect((await tracking.getTrackingAccess(orgA, AppRole.OWNER)).effective).toBe(true);
      await db.query(fs.readFileSync(path.join(process.cwd(), 'migrations/add-workzen-live-screens-entitlement.sql'), 'utf8'));
      expect((await M.OrganizationEntitlement.findOne({ where: { organizationId: orgA, feature: 'WORKZEN_LIVE_SCREENS' } }))?.status).toBe('ENABLED');
      expect((await M.OrganizationEntitlement.findOne({ where: { organizationId: orgB, feature: 'WORKZEN_LIVE_SCREENS' } }))?.status).toBe('DISABLED');
    });

    it('revokes only the selected organization, denies tickets immediately, and queues an unreachable WorkZen', async () => {
      await linkOwner();
      const a = await startFor(ids.mappedA);
      await linkOwner(tokens.ownerB);
      const b = await startFor(ids.mappedB, tokens.ownerB);
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      fake.down = true;
      const delivery = jest.spyOn(service, 'deliverOrganizationLiveRevocations').mockResolvedValue(undefined);
      expect((await adminLiveAccess(orgA, false)).status).toBe(200);
      expect(delivery).toHaveBeenCalledWith(orgA);
      delivery.mockRestore();
      const aRow = await M.WorkzenLiveSession.findByPk(a.body.data.session.id);
      const bRow = await M.WorkzenLiveSession.findByPk(b.body.data.session.id);
      expect(aRow?.status).toBe('STOPPING');
      expect(bRow?.status).toBe('ACTIVE');
      expect((await api(`/sessions/${a.body.data.session.id}/ticket`, tokens.ownerA, 'POST', {})).body.code).toBe('LIVE_SCREENS_DISABLED');
      const tracking = await import('../services/tracking-access.service');
      expect((await tracking.getTrackingAccess(orgA, AppRole.OWNER)).effective).toBe(true);
      expect((await api('/status', tokens.ownerB)).status).toBe(200);
      expect((await M.WorkzenViewerLink.findOne({ where: { organizationId: orgA } }))?.status).toBe('REVOKING');
      await service.deliverOrganizationLiveRevocations(orgA);
      const queued = await M.WorkzenViewerLink.findOne({ where: { organizationId: orgA } });
      expect(queued?.status).toBe('REVOKING');
      expect(queued?.revokeAttempts).toBeGreaterThan(0);
      expect((await M.WorkzenLiveSession.findByPk(a.body.data.session.id))?.status).toBe('STOPPING');
      fake.down = false;
      await service.deliverOrganizationLiveRevocations(orgA);
      expect((await M.WorkzenLiveSession.findByPk(a.body.data.session.id))?.status).toBe('ENDED');
    });

    it('serializes revocation with an in-flight granted operation', async () => {
      const { withLiveScreensGrant } = await import('../services/live-screens-entitlement.service');
      let enter!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => { enter = resolve; });
      const blocked = new Promise<void>((resolve) => { release = resolve; });
      const operation = withLiveScreensGrant(orgA, async () => { enter(); await blocked; });
      await entered;
      let revoked = false;
      const revoke = adminService.setLiveScreensAccess(orgA, false, 'admin@live.test', 1).then(() => { revoked = true; });
      try {
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(revoked).toBe(false);
      } finally {
        release();
      }
      await operation;
      await revoke;
      await expect(withLiveScreensGrant(orgA, async () => undefined)).rejects.toMatchObject({ code: 'LIVE_SCREENS_DISABLED' });
    });

    it('answers 404 to an Owner while the flag is off, and 401 to a caller with no session', async () => {
      process.env.WORKZEN_LIVE_SCREENS_ENABLED = 'false';
      const off = await api('/status', tokens.ownerA);
      expect(off.status).toBe(404);
      expect(off.body.code).toBe('LIVE_SCREENS_DISABLED');
      process.env.WORKZEN_LIVE_SCREENS_ENABLED = 'true';
      expect((await api('/status', null)).status).toBe(401);
      expect((await api('/status', tokens.ownerA)).status).toBe(200);
    });

    it('is OFF by default: unset, empty or anything but "true" keeps every route hidden', async () => {
      for (const value of [undefined, '', '1', 'yes', 'false']) {
        if (value === undefined) delete process.env.WORKZEN_LIVE_SCREENS_ENABLED;
        else process.env.WORKZEN_LIVE_SCREENS_ENABLED = value;
        expect((await api('/employees', tokens.ownerA)).status).toBe(404);
      }
    });

    it('lets only Owners in: managers and employees get 403 on every route', async () => {
      const routes: Array<[string, string]> = [['GET', '/status'], ['GET', '/link'], ['POST', '/link'], ['POST', '/link/complete'], ['DELETE', '/link'], ['GET', '/employees'], ['POST', '/sessions'], ['GET', '/sessions/x'], ['POST', '/sessions/x/ticket'], ['POST', '/sessions/x/stop'], ['POST', '/authorize']];
      for (const token of [tokens.managerA, tokens.employeeA]) {
        for (const [method, route] of routes) {
          const response = await api(route, token, method, method === 'POST' ? {} : undefined);
          expect([403]).toContain(response.status);
        }
      }
      expect(fake.calls).toHaveLength(0);
    });

    it('needs effective Tracking access: an Owner without the WORKZEN licence is refused', async () => {
      await setEntitlement(orgA, 'DISABLED');
      const response = await api('/employees', tokens.ownerA);
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('FEATURE_LOCKED');
      expect(fake.calls).toHaveLength(0);
    });

    it('needs the Tracking grant when Tracking is in per-organization mode', async () => {
      process.env.WORKZEN_TRACKING_GLOBAL_ENABLED = 'false';
      expect((await api('/status', tokens.ownerA)).status).toBe(403);
      await M.OrganizationEntitlement.findOrCreate({ where: { organizationId: orgA, feature: 'WORKZEN_TRACKING' }, defaults: { organizationId: orgA, feature: 'WORKZEN_TRACKING', status: 'ENABLED' } });
      expect((await api('/status', tokens.ownerA)).status).toBe(200);
      await M.OrganizationEntitlement.destroy({ where: { organizationId: orgA, feature: 'WORKZEN_TRACKING' } });
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('scope handling', () => {
    it('never adds screens:live to a connection by itself, and refuses the link without it', async () => {
      await connectionA.update({ scopes: 'attendance:read employees:read' });
      const status = await api('/status', tokens.ownerA);
      expect(status.body.data.scopeGranted).toBe(false);
      const link = await api('/link', tokens.ownerA, 'POST', {});
      expect(link.status).toBe(403);
      expect(link.body.code).toBe('SCOPE_MISSING');
      expect(fake.calls).toHaveLength(0);
      await connectionA.reload();
      expect(connectionA.scopes).toBe('attendance:read employees:read');
    });

    it('has one explicit, Owner-started path to request the wider permission, keeping existing scopes', async () => {
      await connectionA.update({ scopes: 'attendance:read employees:read' });
      const response = await api('/authorize', tokens.ownerA, 'POST', {});
      expect(response.status).toBe(200);
      const url = new URL(response.body.data.authorizationUrl);
      expect(url.searchParams.get('scope')!.split(' ').sort()).toEqual(['attendance:read', 'employees:read', 'screens:live']);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      await connectionA.reload();
      expect(connectionA.scopes).toBe('attendance:read employees:read'); // unchanged until WorkZen approves
      expect(fake.calls).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('owner identity link', () => {
    it('sends the authenticated Owner, ignores any identity in the request, and stores the verifier encrypted', async () => {
      const response = await api('/link', tokens.ownerA, 'POST', { externalUserId: '999', userId: ids.owner2A, organizationId: orgB, role: 'ADMIN' });
      expect(response.status).toBe(201);
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(response.body.data.approvalUrl).toBe(`${BASE}/integrations/viewer-links/approve?request=req-1#n=${NONCE}`);

      const sent = fake.callsTo('POST', '/viewer-links/requests')[0];
      expect(sent.token).toBe('at-A');
      const sentBody = sent.body as Record<string, string>;
      expect(sentBody.externalUserId).toBe(String(ids.ownerA));
      expect(sentBody.externalOrganizationLabel).toBe('Tenant A');
      expect(Object.keys(sentBody).sort()).toEqual(['codeChallenge', 'externalOrganizationLabel', 'externalUserId', 'externalUserLabel']);

      const row = (await M.WorkzenViewerLink.findOne({ where: { organizationId: orgA, userId: ids.ownerA } }))!;
      expect(row.status).toBe('PENDING');
      expect(row.connectionId).toBe(connectionA.id);
      const verifier = secrets.decryptWorkzenSecret(row.encryptedVerifier!);
      expect(crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url')).toBe(sentBody.codeChallenge);
      expect(row.encryptedVerifier).not.toContain(verifier);
      expect(JSON.stringify(row.toJSON())).not.toContain(NONCE);
    });

    it('stays pending until WorkZen has the approval, then activates and clears the verifier', async () => {
      await api('/link', tokens.ownerA, 'POST', {});
      const early = await api('/link/complete', tokens.ownerA, 'POST', {});
      expect(early.status).toBe(409);
      expect(early.body.code).toBe('LINK_PENDING_APPROVAL');
      expect((await M.WorkzenViewerLink.findOne({ where: { userId: ids.ownerA } }))!.status).toBe('PENDING');

      fake.approveLatest();
      const done = await api('/link/complete', tokens.ownerA, 'POST', {});
      expect(done.status).toBe(200);
      expect(done.body.data.link.state).toBe('ACTIVE');
      const row = (await M.WorkzenViewerLink.findOne({ where: { userId: ids.ownerA } }))!;
      expect(row.status).toBe('ACTIVE');
      expect(row.encryptedVerifier).toBeNull();
      expect(row.linkedAt).not.toBeNull();

      const completeCalls = fake.callsTo('POST', '/complete').length;
      const again = await api('/link/complete', tokens.ownerA, 'POST', {});
      expect(again.body.data.link.state).toBe('ACTIVE');
      expect(fake.callsTo('POST', '/complete')).toHaveLength(completeCalls); // never completed twice
    });

    it('expires an old request locally and refuses to complete it', async () => {
      await api('/link', tokens.ownerA, 'POST', {});
      await M.WorkzenViewerLink.update({ requestExpiresAt: new Date(Date.now() - 1000) }, { where: { userId: ids.ownerA } });
      fake.approveLatest();
      const response = await api('/link/complete', tokens.ownerA, 'POST', {});
      expect(response.status).toBe(410);
      expect(response.body.code).toBe('LINK_EXPIRED');
      const row = (await M.WorkzenViewerLink.findOne({ where: { userId: ids.ownerA } }))!;
      expect(row.status).toBe('EXPIRED');
      expect(row.encryptedVerifier).toBeNull();
      expect(fake.callsTo('POST', '/complete')).toHaveLength(0);
    });

    it('does not let a second request while one link is already active, and gives each Owner their own link', async () => {
      await linkOwner(tokens.ownerA);
      expect((await api('/link', tokens.ownerA, 'POST', {})).body.code).toBe('ALREADY_LINKED');
      await linkOwner(tokens.owner2A);
      const links = await M.WorkzenViewerLink.findAll({ where: { organizationId: orgA, status: 'ACTIVE' } });
      expect(links.map((l) => l.userId).sort()).toEqual([ids.ownerA, ids.owner2A].sort());
    });

    it('lets the Owner withdraw the link, which ends it at WorkZen', async () => {
      await linkOwner();
      const response = await api('/link', tokens.ownerA, 'DELETE');
      expect(response.status).toBe(200);
      expect(response.body.data.link.state).toBe('NOT_LINKED');
      expect(fake.isLinked('at-A', String(ids.ownerA))).toBe(false);
      expect((await M.WorkzenViewerLink.findOne({ where: { userId: ids.ownerA } }))!.status).toBe('REVOKED');
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('employees and sessions', () => {
    it('records a local start time when WorkZen returns an invalid start timestamp', async () => {
      await linkOwner();
      fake.startedAtOverride = 'invalid timestamp';
      const before = Date.now();
      const started = await startFor(ids.mappedA);
      const after = Date.now();
      expect(started.status).toBe(201);
      const row = await M.WorkzenLiveSession.findOne({ where: { organizationId: orgA } });
      expect(row).not.toBeNull();
      expect(row!.startedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(row!.startedAt.getTime()).toBeLessThanOrEqual(after);
    });

    it('lists only people of this organization with an ACTIVE WorkZen mapping, whatever the live list returns', async () => {
      await linkOwner();
      mapAtWorkzen('at-A', ids.unmappedA, 'PENDING');
      const response = await api('/employees', tokens.ownerA);
      expect(response.status).toBe(200);
      expect(response.body.data.items).toEqual([{ employeeId: ids.mappedA, displayName: 'mappedA Test', availability: 'AVAILABLE' }]);
    });

    it('needs a link before anything can be listed or started', async () => {
      expect((await api('/employees', tokens.ownerA)).body.code).toBe('LINK_REQUIRED');
      expect((await startFor(ids.mappedA)).body.code).toBe('LINK_REQUIRED');
      expect(fake.callsTo('POST', '/screen-live/sessions')).toHaveLength(0);
    });

    it('starts a session only for a confirmed, same-organization employee, and validates the input', async () => {
      await linkOwner();
      expect((await startFor(ids.unmappedA)).body.code).toBe('EMPLOYEE_NOT_AVAILABLE');
      expect((await startFor(ids.mappedB)).body.code).toBe('EMPLOYEE_NOT_AVAILABLE'); // another organization
      expect((await startFor(987654)).body.code).toBe('EMPLOYEE_NOT_AVAILABLE');
      expect((await api('/sessions', tokens.ownerA, 'POST', { employeeId: '12' })).status).toBe(400);
      expect((await api('/sessions', tokens.ownerA, 'POST', { employeeId: 0 })).status).toBe(400);
      expect((await api('/sessions', tokens.ownerA, 'POST', {})).status).toBe(400);
      expect(fake.callsTo('POST', '/screen-live/sessions')).toHaveLength(0); // WorkZen was never asked

      const started = await startFor(ids.mappedA);
      expect(started.status).toBe(201);
      expect(started.body.data.session).toMatchObject({ status: 'ACTIVE', employee: { id: ids.mappedA }, indicatorConfirmed: false });
      expect((fake.callsTo('POST', '/screen-live/sessions')[0].body as Record<string, string>)).toEqual({ externalUserId: String(ids.ownerA), externalEmployeeId: String(ids.mappedA) });
      const row = (await M.WorkzenLiveSession.findOne({ where: { organizationId: orgA } }))!;
      expect(row).toMatchObject({ ownerUserId: ids.ownerA, employeeUserId: ids.mappedA, connectionId: connectionA.id });

      // Starting again returns the same session, not a second one.
      const again = await startFor(ids.mappedA);
      expect(again.body.data.session.id).toBe(started.body.data.session.id);
      expect(await M.WorkzenLiveSession.count({ where: { organizationId: orgA } })).toBe(1);
    });

    it('keeps sessions to their Owner and organization', async () => {
      await linkOwner();
      const started = await startFor(ids.mappedA);
      const id = started.body.data.session.id as string;
      await linkOwner(tokens.owner2A);

      for (const token of [tokens.owner2A, tokens.ownerB]) {
        expect((await api(`/sessions/${id}`, token)).body.code).toBe('SESSION_NOT_FOUND');
        expect((await api(`/sessions/${id}/ticket`, token, 'POST', {})).body.code).toBe('SESSION_NOT_FOUND');
        expect((await api(`/sessions/${id}/stop`, token, 'POST', {})).body.code).toBe('SESSION_NOT_FOUND');
      }
      expect((await api('/sessions/not-a-uuid', tokens.ownerA)).status).toBe(404);
      expect(fake.callsTo('POST', '/stop')).toHaveLength(0);
      expect((await api(`/sessions/${id}`, tokens.ownerA)).status).toBe(200);
    });

    it('does not ask for a ticket until the employee indicator is confirmed, and never stores the ticket', async () => {
      await linkOwner();
      const id = (await startFor(ids.mappedA)).body.data.session.id as string;

      const early = await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {});
      expect(early.status).toBe(409);
      expect(early.body.code).toBe('INDICATOR_NOT_CONFIRMED');
      expect(fake.callsTo('POST', '/viewer-tickets')).toHaveLength(0); // the ticket endpoint was never called

      fake.indicatorConfirmed = true;
      const status = await api(`/sessions/${id}`, tokens.ownerA);
      expect(status.body.data.session.indicatorConfirmed).toBe(true);
      const ticket = await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {});
      expect(ticket.status).toBe(201);
      expect(ticket.headers.get('cache-control')).toContain('no-store');
      expect(ticket.body.data).toMatchObject({ ticket: TICKET, websocketUrl: 'wss://api.workzen.example.test/api/v1/ws/screen-live' });
      expect(Object.keys(ticket.body.data).sort()).toEqual(['expiresAt', 'ticket', 'websocketUrl']);

      const stored = JSON.stringify([...(await M.WorkzenLiveSession.findAll()), ...(await M.WorkzenViewerLink.findAll())].map((r) => r.toJSON()));
      expect(stored).not.toContain(TICKET);
      expect(JSON.stringify(status.body)).not.toContain('at-A');
    });

    it('stops a session at WorkZen, ends it locally and refuses further tickets', async () => {
      await linkOwner();
      const id = (await startFor(ids.mappedA)).body.data.session.id as string;
      const stopped = await api(`/sessions/${id}/stop`, tokens.ownerA, 'POST', {});
      expect(stopped.status).toBe(200);
      expect(stopped.body.data.session.status).toBe('ENDED');
      expect(fake.callsTo('POST', '/stop')).toHaveLength(1);
      fake.indicatorConfirmed = true;
      expect((await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {})).body.code).toBe('SESSION_ENDED');
    });

    it.each([
      [409, 'SCREEN_LIVE_AGENT_OFFLINE', 409, 'EMPLOYEE_APP_OFFLINE'],
      [409, 'SCREEN_LIVE_INDICATOR_UNSUPPORTED', 409, 'EMPLOYEE_APP_OUTDATED'],
      [403, 'SCREEN_LIVE_POLICY_DISABLED', 403, 'MONITORING_POLICY_DISABLED'],
      [403, 'EMPLOYEE_MONITORING_POLICY_DISABLED', 403, 'EMPLOYEE_MONITORING_DISABLED'],
      [409, 'SCREEN_LIVE_TIME_SESSION_ENDED', 409, 'EMPLOYEE_NOT_TRACKING'],
      [403, 'INTEGRATION_SCOPE_DENIED', 403, 'SCOPE_MISSING'],
      [403, 'VIEWER_LINK_REQUIRED', 409, 'LINK_REQUIRED'],
    ])('turns WorkZen %i %s into %i %s, without WorkZen\'s own text', async (httpStatus, workzenCode, status, code) => {
      await linkOwner();
      fake.failWith = { status: httpStatus, code: workzenCode };
      const response = await startFor(ids.mappedA);
      expect(response.status).toBe(status);
      expect(response.body.code).toBe(code);
      expect(response.text).not.toContain(WORKZEN_MESSAGE);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('revocation and continuity', () => {
    async function activeSession() {
      await linkOwner();
      const id = (await startFor(ids.mappedA)).body.data.session.id as string;
      return id;
    }

    async function linkRow() {
      return (await M.WorkzenViewerLink.findOne({ where: { organizationId: orgA, userId: ids.ownerA } }))!;
    }

    it('withdraws the link and stops sessions when the Owner is no longer an Owner', async () => {
      const id = await activeSession();
      await M.User.update({ roleId: employeeRoleId }, { where: { id: ids.ownerA } });

      // The request guard already refuses, before any sweep runs.
      expect((await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {})).status).toBe(403);

      const summary = await service.runLiveScreensMaintenance();
      expect(summary.linksRevoked).toBe(1);
      expect((await linkRow()).status).toBe('REVOKED');
      expect((await linkRow()).revokeReason).toBe('OWNER_ROLE_LOST');
      expect(fake.isLinked('at-A', String(ids.ownerA))).toBe(false);
      expect(fake.callsTo('DELETE', '/viewer-links/users/')).toHaveLength(1);
      expect((await M.WorkzenLiveSession.findOne({ where: { organizationId: orgA } }))!.status).toBe('ENDED');
      expect(fake.sessions.get([...fake.sessions.keys()][0])!.status).toBe('ENDED');
    });

    it('withdraws the link when the Tracking entitlement is removed', async () => {
      await activeSession();
      await setEntitlement(orgA, 'DISABLED');
      await service.runLiveScreensMaintenance();
      expect((await linkRow()).revokeReason).toBe('TRACKING_ENTITLEMENT_LOST');
      expect((await linkRow()).status).toBe('REVOKED');
    });

    it('withdraws the link when the Owner is deactivated', async () => {
      await activeSession();
      await M.User.update({ status: 'INACTIVE' }, { where: { id: ids.ownerA } });
      await service.runLiveScreensMaintenance();
      expect((await linkRow()).revokeReason).toBe('OWNER_DEACTIVATED');
    });

    it('withdraws every link and stops every session when the feature flag is turned off', async () => {
      await activeSession();
      await linkOwner(tokens.owner2A);
      process.env.WORKZEN_LIVE_SCREENS_ENABLED = 'false';
      const summary = await service.runLiveScreensMaintenance();
      expect(summary.linksRevoked).toBe(2);
      expect(await M.WorkzenViewerLink.count({ where: { status: 'ACTIVE' } })).toBe(0);
      expect((await linkRow()).revokeReason).toBe('FEATURE_DISABLED');
      expect(await M.WorkzenLiveSession.count({ where: { status: 'ACTIVE' } })).toBe(0);
    });

    it('withdraws links and stops sessions BEFORE the WorkZen connection is revoked, when the organization disconnects', async () => {
      await activeSession();
      await connectionService.disconnectConnection(orgA);
      const order = fake.calls.map((c) => `${c.method} ${c.path.split('?')[0]}`);
      const deleted = order.findIndex((entry) => entry.startsWith('DELETE /integration/v1/viewer-links/users/'));
      const revoked = order.indexOf('POST /integrations/oauth/revoke');
      expect(deleted).toBeGreaterThanOrEqual(0);
      expect(revoked).toBeGreaterThan(deleted);
      expect((await linkRow()).status).toBe('REVOKED');
      expect((await linkRow()).revokeReason).toBe('WORKZEN_DISCONNECTED');
      expect(await M.WorkzenLiveSession.count({ where: { organizationId: orgA, status: 'ACTIVE' } })).toBe(0);
    });

    it('withdraws the link when the live-screen scope disappears from the connection', async () => {
      await activeSession();
      await connectionA.update({ scopes: 'attendance:read employees:read' });
      await service.runLiveScreensMaintenance();
      expect((await linkRow()).revokeReason).toBe('SCOPE_REMOVED');
    });

    it('notices a link that was revoked on the WorkZen side and ends everything locally', async () => {
      const id = await activeSession();
      fake.sessions.clear();
      (fake as unknown as { links: Map<string, string> }).links.clear();
      await service.runLiveScreensMaintenance();
      expect((await linkRow()).revokeReason).toBe('REVOKED_AT_WORKZEN');
      expect((await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {})).body.code).toBe('LINK_REQUIRED');
    });

    it('stops a session whose WorkZen mapping is no longer ACTIVE, and one that has expired', async () => {
      const id = await activeSession();
      mapAtWorkzen('at-A', ids.mappedA, 'REVOKED');
      await service.runLiveScreensMaintenance();
      const row = (await M.WorkzenLiveSession.findByPk(id))!;
      expect(row.status).toBe('ENDED');
      expect(row.endReason).toBe('EMPLOYEE_NOT_ELIGIBLE');
      expect(fake.callsTo('POST', '/stop')).toHaveLength(1);

      mapAtWorkzen('at-A', ids.mappedA, 'ACTIVE');
      const second = (await startFor(ids.mappedA)).body.data.session.id as string;
      await M.WorkzenLiveSession.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: second } });
      await service.runLiveScreensMaintenance();
      expect((await M.WorkzenLiveSession.findByPk(second))!.endReason).toBe('SESSION_EXPIRED');
    });

    it('fails closed when WorkZen cannot be reached: tickets stop at once, delivery retries with capped backoff', async () => {
      const id = await activeSession();
      fake.indicatorConfirmed = true;
      fake.down = true;

      const withdrawn = await api('/link', tokens.ownerA, 'DELETE');
      expect(withdrawn.status).toBe(200);
      expect(withdrawn.body.data.link.state).toBe('REVOKING'); // not delivered yet, but already withdrawn locally
      expect((await linkRow()).status).toBe('REVOKING');

      // From this moment Flowtrium issues nothing, even though WorkZen is unreachable.
      expect((await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {})).body.code).toBe('REVOCATION_PENDING');
      expect((await startFor(ids.mappedA)).body.code).toBe('REVOCATION_PENDING');
      expect((await api('/link', tokens.ownerA, 'POST', {})).body.code).toBe('REVOCATION_PENDING');
      expect((await M.WorkzenLiveSession.findByPk(id))!.status).toBe('STOPPING');
      expect(fake.callsTo('POST', '/viewer-tickets')).toHaveLength(0);

      // Retries back off, and the wait never exceeds 30 seconds.
      let now = Date.now();
      for (let i = 0; i < 8; i += 1) {
        now += 60_000;
        await service.runLiveScreensMaintenance(new Date(now));
      }
      const stuck = await linkRow();
      expect(stuck.status).toBe('REVOKING');
      expect(stuck.revokeAttempts).toBeGreaterThanOrEqual(8);
      expect(stuck.nextRevokeAt!.getTime() - Date.now()).toBeLessThanOrEqual(30_000 + 5_000);
      expect(stuck.lastErrorCode).toBe('WORKZEN_UNAVAILABLE');

      // WorkZen comes back: the withdrawal is delivered, the link is revoked and the sessions end.
      fake.down = false;
      await service.runLiveScreensMaintenance(new Date(now + 120_000));
      expect((await linkRow()).status).toBe('REVOKED');
      expect(fake.isLinked('at-A', String(ids.ownerA))).toBe(false);
      expect((await M.WorkzenLiveSession.findByPk(id))!.status).toBe('ENDED');
    });

    it('runs on its own timer, without any request', async () => {
      await activeSession();
      await M.User.update({ roleId: employeeRoleId }, { where: { id: ids.ownerA } });
      const stop = jobs.startWorkzenLiveScreensJob(25);
      try {
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline && (await linkRow()).status !== 'REVOKED') {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect((await linkRow()).status).toBe('REVOKED');
      } finally {
        stop();
        await stop.idle();
      }
    });

    it('renews the lease of every healthy link on every pass, and never renews one that is ineligible', async () => {
      await activeSession();
      await service.runLiveScreensMaintenance();
      await service.runLiveScreensMaintenance();
      const renewals = fake.callsTo('POST', '/renew');
      expect(renewals).toHaveLength(2);
      expect(renewals[0].token).toBe('at-A');
      expect(renewals[0].path).toContain(`/viewer-links/users/${ids.ownerA}/renew`);
      expect(renewals[0].body).toEqual({});

      await M.User.update({ roleId: employeeRoleId }, { where: { id: ids.ownerA } });
      await service.runLiveScreensMaintenance();
      expect(fake.callsTo('POST', '/renew')).toHaveLength(2); // withdrawn instead of renewed
      expect((await linkRow()).status).toBe('REVOKED');
    });

    it('keeps WorkZen\'s stream alive across a long time only because the lease keeps being renewed', async () => {
      const id = await activeSession();
      for (let i = 0; i < 4; i += 1) {
        fake.advance(40_000); // 160 seconds in total, far beyond one 45 second lease
        await service.runLiveScreensMaintenance();
      }
      expect(fake.sessions.get([...fake.sessions.keys()][0])!.status).toBe('ACTIVE');
      expect((await api(`/sessions/${id}`, tokens.ownerA)).body.data.session.status).toBe('ACTIVE');
    });

    it('lets WorkZen end the stream by itself when WorkZen cannot be told, and recovers with the next renewal', async () => {
      const id = await activeSession();
      fake.indicatorConfirmed = true;

      // Flowtrium can reach nobody: renewals fail, but the link is not withdrawn because nothing was revoked.
      fake.down = true;
      await service.runLiveScreensMaintenance();
      expect((await linkRow()).status).toBe('ACTIVE');
      // The lease runs out at WorkZen on its own, which ends the stream there.
      fake.advance(fake.leaseMs + 1000);
      fake.down = false;
      expect(fake.sessions.get([...fake.sessions.keys()][0])!.status).toBe('ENDED');

      // Until a renewal arrives, WorkZen refuses new work and Flowtrium reports it as a temporary state.
      const lapsed = await startFor(ids.mappedA);
      expect(lapsed.status).toBe(409);
      expect(lapsed.body.code).toBe('LINK_LAPSED');
      // Flowtrium learns the session ended the next time it is read.
      expect((await api(`/sessions/${id}`, tokens.ownerA)).body.code).toBe('LINK_LAPSED');

      await service.runLiveScreensMaintenance(); // renews
      expect((await api(`/sessions/${id}`, tokens.ownerA)).body.data.session.status).toBe('ENDED');
      expect((await startFor(ids.mappedA)).status).toBe(201);
    });

    it('treats a WorkZen refusal to renew as a link that is gone', async () => {
      await activeSession();
      fake.renewFailWith = { status: 403, code: 'VIEWER_LINK_OWNER_REQUIRED' };
      await service.runLiveScreensMaintenance();
      expect((await linkRow()).status).toBe('REVOKED');
      expect((await linkRow()).revokeReason).toBe('REVOKED_AT_WORKZEN');
    });

    it('keeps the link when a renewal merely fails, so a short WorkZen outage costs nothing', async () => {
      await activeSession();
      fake.renewFailWith = { status: 503, code: 'SERVICE_UNAVAILABLE' };
      await service.runLiveScreensMaintenance();
      expect((await linkRow()).status).toBe('ACTIVE');
    });

    it('expires an unused link request on the sweep', async () => {
      await api('/link', tokens.ownerA, 'POST', {});
      await M.WorkzenViewerLink.update({ requestExpiresAt: new Date(Date.now() - 1000) }, { where: { userId: ids.ownerA } });
      await service.runLiveScreensMaintenance();
      const row = await linkRow();
      expect(row.status).toBe('EXPIRED');
      expect(row.encryptedVerifier).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('WorkZen employee mappings (production scenario: remote ACTIVE, local table empty)', () => {
    it('lists the employees WorkZen maps as ACTIVE even though the local mapping table is empty', async () => {
      await linkOwner();
      expect(await M.WorkzenEmployeeMapping.count({ where: { organizationId: orgA } })).toBe(0);
      const response = await api('/employees', tokens.ownerA);
      expect(response.status).toBe(200);
      expect(response.body.data.items).toEqual([{ employeeId: ids.mappedA, displayName: 'mappedA Test', availability: 'AVAILABLE' }]);
    });

    it('starts a session for an employee WorkZen maps as ACTIVE, with no local mapping row', async () => {
      await linkOwner();
      expect(await M.WorkzenEmployeeMapping.count({ where: { organizationId: orgA } })).toBe(0);
      const started = await startFor(ids.mappedA);
      expect(started.status).toBe(201);
      expect(started.body.data.session).toMatchObject({ status: 'ACTIVE', employee: { id: ids.mappedA } });
      expect(fake.callsTo('POST', '/screen-live/sessions')).toHaveLength(1);
    });

    it('keeps an employee listed with APP_UPDATE_REQUIRED instead of dropping them when the desktop agent is old', async () => {
      await linkOwner();
      fake.employees = fake.employees.map((e) =>
        e.externalEmployeeId === String(ids.mappedA) ? { ...e, availability: 'APP_UPDATE_REQUIRED' } : e,
      );
      const response = await api('/employees', tokens.ownerA);
      expect(response.status).toBe(200);
      expect(response.body.data.items).toEqual([{ employeeId: ids.mappedA, displayName: 'mappedA Test', availability: 'APP_UPDATE_REQUIRED' }]);
    });

    it('does not list or start an employee whose WorkZen mapping is not ACTIVE', async () => {
      await linkOwner();
      mapAtWorkzen('at-A', ids.mappedA, 'PENDING');
      expect((await api('/employees', tokens.ownerA)).body.data.items).toEqual([]);
      expect((await startFor(ids.mappedA)).body.code).toBe('EMPLOYEE_NOT_AVAILABLE');
      expect(fake.callsTo('POST', '/screen-live/sessions')).toHaveLength(0);
    });

    it('finds an employee on a later page of WorkZen mappings', async () => {
      await linkOwner();
      // 130 other mappings fill page 1 (100 per page), pushing the real employee onto page 2.
      for (let i = 0; i < 130; i += 1) mapAtWorkzen('at-A', 500_000 + i);
      mapAtWorkzen('at-A', ids.mappedA);
      const response = await api('/employees', tokens.ownerA);
      expect(response.body.data.items.map((i: { employeeId: number }) => i.employeeId)).toEqual([ids.mappedA]);
    });

    it('removes an employee from the list and blocks new sessions once the mapping is removed at WorkZen', async () => {
      await linkOwner();
      expect((await api('/employees', tokens.ownerA)).body.data.items).toHaveLength(1);
      fake.unmap('at-A', ids.mappedA);
      expect((await api('/employees', tokens.ownerA)).body.data.items).toEqual([]);
      expect((await startFor(ids.mappedA)).body.code).toBe('EMPLOYEE_NOT_AVAILABLE');
    });

    it('stops a running session when its mapping is removed at WorkZen', async () => {
      await linkOwner();
      const id = (await startFor(ids.mappedA)).body.data.session.id as string;
      fake.unmap('at-A', ids.mappedA);
      await service.runLiveScreensMaintenance();
      const row = (await M.WorkzenLiveSession.findByPk(id))!;
      expect(row.status).toBe('ENDED');
      expect(row.endReason).toBe('EMPLOYEE_NOT_ELIGIBLE');
      expect(fake.callsTo('POST', '/stop')).toHaveLength(1);
    });

    it('tolerates a short mapping outage but lets the lease expire even when renewal remains reachable', async () => {
      await linkOwner();
      const id = (await startFor(ids.mappedA)).body.data.session.id as string;
      const row = (await M.WorkzenLiveSession.findByPk(id))!;
      // Only the mapping endpoint fails: renewal, reads, stops and tickets are still reachable.
      fake.employeesFailWith = { status: 500, code: 'INTERNAL' };
      await service.runLiveScreensMaintenance();
      expect((await M.WorkzenLiveSession.findByPk(id))!.status).toBe('ACTIVE');
      expect(fake.callsTo('POST', '/stop')).toHaveLength(0);
      expect(fake.sessions.get(row.workzenSessionId)!.status).toBe('ACTIVE');

      // Repeated passes must not extend the lease on an unverified mapping.
      for (let i = 0; i < 3; i += 1) {
        fake.advance(20_000);
        await service.runLiveScreensMaintenance();
      }
      expect(fake.callsTo('POST', '/renew')).toHaveLength(0);
      expect(fake.leaseLapsed(`at-A|${ids.ownerA}`)).toBe(true);
      expect(fake.sessions.get(row.workzenSessionId)!.status).toBe('ENDED');
      expect(fake.isLinked('at-A', String(ids.ownerA))).toBe(true);
      fake.indicatorConfirmed = true;
      const ticket = await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {});
      expect(ticket.status).toBe(409);
      expect(ticket.body.code).toBe('LINK_LAPSED');
      expect(fake.callsTo('POST', '/viewer-tickets')).toHaveLength(0);

      // Recovery renews the link, but cannot resurrect the session that WorkZen already ended.
      fake.employeesFailWith = null;
      await service.runLiveScreensMaintenance();
      expect(fake.callsTo('POST', '/renew')).toHaveLength(1);
      expect((await api(`/sessions/${id}`, tokens.ownerA)).body.data.session.status).toBe('ENDED');
      const endedTicket = await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {});
      expect(endedTicket.status).toBe(409);
      expect(endedTicket.body.code).toBe('SESSION_ENDED');
      expect(fake.callsTo('POST', '/viewer-tickets')).toHaveLength(0);
    });

    it('withholds renewal during a mapping outage even after a failed stop leaves the session STOPPING', async () => {
      await linkOwner();
      const id = (await startFor(ids.mappedA)).body.data.session.id as string;
      const row = (await M.WorkzenLiveSession.findByPk(id))!;
      fake.unmap('at-A', ids.mappedA);
      fake.stopFailWith = { status: 500, code: 'INTERNAL' };
      await service.runLiveScreensMaintenance();
      expect((await M.WorkzenLiveSession.findByPk(id))!.status).toBe('STOPPING');
      expect(fake.callsTo('POST', '/stop')).toHaveLength(1);
      expect(fake.sessions.get(row.workzenSessionId)!.status).toBe('ACTIVE');
      fake.indicatorConfirmed = true;
      const ticket = await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {});
      expect(ticket.status).toBe(409);
      expect(ticket.body.code).toBe('SESSION_STOPPING');
      expect(fake.callsTo('POST', '/viewer-tickets')).toHaveLength(0);

      // Pending stops must still be checked when mapping reads fail on subsequent passes.
      fake.employeesFailWith = { status: 500, code: 'INTERNAL' };
      for (let i = 1; i <= 3; i += 1) {
        fake.advance(20_000);
        await service.runLiveScreensMaintenance(new Date(Date.now() + i * 20_000));
      }
      expect(fake.callsTo('POST', '/renew')).toHaveLength(0);
      expect(fake.sessions.get(row.workzenSessionId)!.status).toBe('ENDED');

      expect((await M.WorkzenLiveSession.findByPk(id))!.status).toBe('STOPPING');
      // Once eligibility can be confirmed again, renewal allows delivery of the queued stop.
      fake.employeesFailWith = null;
      fake.stopFailWith = null;
      mapAtWorkzen('at-A', ids.mappedA);
      await service.runLiveScreensMaintenance(new Date(Date.now() + 80_000));
      expect(fake.callsTo('POST', '/renew')).toHaveLength(1);
      expect((await M.WorkzenLiveSession.findByPk(id))!).toMatchObject({ status: 'ENDED', endReason: 'EMPLOYEE_NOT_ELIGIBLE', nextStopAt: null });
      expect(fake.sessions.get(row.workzenSessionId)!.status).toBe('ENDED');
    });

    it('lists nobody, rather than everybody, when WorkZen cannot return the mappings', async () => {
      await linkOwner();
      fake.employeesFailWith = { status: 500, code: 'INTERNAL' };
      const response = await api('/employees', tokens.ownerA);
      expect(response.status).toBe(502);
      expect(response.body.code).toBe('WORKZEN_UNAVAILABLE');
      expect(response.body.data).toBeUndefined();
      expect(response.text).not.toContain(WORKZEN_MESSAGE);
      const started = await startFor(ids.mappedA);
      expect(started.status).toBe(502);
      expect(started.body.code).toBe('WORKZEN_UNAVAILABLE');
      expect(fake.callsTo('POST', '/screen-live/sessions')).toHaveLength(0);
    });

    it("never lists or starts another organization's employee, even when WorkZen maps them under this connection", async () => {
      await linkOwner();
      // A Tenant B employee id appears in Tenant A's connection mappings. The local organization check must still refuse it.
      mapAtWorkzen('at-A', ids.mappedB);
      fake.employees = [...fake.employees, { externalEmployeeId: String(ids.mappedB), displayName: 'Other tenant', availability: 'AVAILABLE' }];
      expect((await api('/employees', tokens.ownerA)).body.data.items.map((i: { employeeId: number }) => i.employeeId)).toEqual([ids.mappedA]);
      expect((await startFor(ids.mappedB)).body.code).toBe('EMPLOYEE_NOT_AVAILABLE');
      expect(fake.callsTo('POST', '/screen-live/sessions')).toHaveLength(0);
    });

    it("keeps tenants separate: Tenant B's Owner sees only Tenant B's mapped employees", async () => {
      await linkOwner(tokens.ownerB);
      const response = await api('/employees', tokens.ownerB);
      expect(response.body.data.items).toEqual([{ employeeId: ids.mappedB, displayName: 'mappedB Test', availability: 'AVAILABLE' }]);
    });

    it("does not let Tenant A's Owner start a session through Tenant B's connection", async () => {
      await linkOwner();
      // Tenant B's connection maps Tenant A's employee. Tenant A's token is at-A, so only at-A's mappings are consulted.
      mapAtWorkzen('at-B', ids.mappedA);
      fake.unmap('at-A', ids.mappedA);
      expect((await startFor(ids.mappedA)).body.code).toBe('EMPLOYEE_NOT_AVAILABLE');
      expect(fake.callsTo('POST', '/screen-live/sessions')).toHaveLength(0);
    });

    it('revokes the session when the Owner link is withdrawn, even though the mapping is still ACTIVE', async () => {
      await linkOwner();
      const id = (await startFor(ids.mappedA)).body.data.session.id as string;
      const row = (await M.WorkzenLiveSession.findByPk(id))!;
      const withdrawn = await api('/link', tokens.ownerA, 'DELETE');
      expect(withdrawn.status).toBe(200);
      expect((await M.WorkzenLiveSession.findByPk(id))!).toMatchObject({ status: 'ENDED', endReason: 'OWNER_UNLINKED', nextStopAt: null });
      expect((await M.WorkzenLiveSession.findByPk(id))!.endedAt).not.toBeNull();
      expect((await M.WorkzenViewerLink.findByPk(row.viewerLinkId))!.status).toBe('REVOKED');
      expect(fake.isLinked('at-A', String(ids.ownerA))).toBe(false);
      expect(fake.sessions.get(row.workzenSessionId)!.status).toBe('ENDED');
      expect(fake.callsTo('DELETE', '/viewer-links/users/')).toHaveLength(1);
      fake.indicatorConfirmed = true;
      const ticket = await api(`/sessions/${id}/ticket`, tokens.ownerA, 'POST', {});
      expect(ticket.status).toBe(409);
      expect(ticket.body.code).toBe('LINK_REQUIRED');
      expect(fake.callsTo('POST', '/viewer-tickets')).toHaveLength(0);
      await service.runLiveScreensMaintenance();
      expect((await M.WorkzenLiveSession.findByPk(id))!.status).toBe('ENDED');
      expect(fake.sessions.get(row.workzenSessionId)!.status).toBe('ENDED');
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  describe('housekeeping', () => {
    it('removes link and session rows when an organization or a user is purged', () => {
      const source = fs.readFileSync(path.join(__dirname, '../services/deletion.service.ts'), 'utf8');
      for (const statement of [
        'DELETE FROM "workzen_live_sessions" WHERE "organizationId" = :id',
        'DELETE FROM "workzen_viewer_links" WHERE "organizationId" = :id',
        'DELETE FROM "workzen_viewer_links" WHERE "userId" = :from',
      ]) {
        expect(source).toContain(statement);
      }
      expect(source).toContain('"workzen_live_sessions" WHERE "ownerUserId" = :from OR "employeeUserId" = :from');
    });
  });
});
