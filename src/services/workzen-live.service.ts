import { Op } from 'sequelize';
import sequelize from '../config/database';
import { getWorkzenOAuthConfig, isWorkzenOAuthConfigured } from '../config/workzen.config';
import { LIVE_SCREENS_SCOPE, isLiveScreensEnabled } from '../config/workzen-live.config';
import { WorkzenConnection, WorkzenConnectionStatus } from '../models/workzen-connection.model';
import { WorkzenViewerLink, WorkzenViewerLinkStatus as LinkStatus } from '../models/workzen-viewer-link.model';
import { WorkzenLiveSession, WorkzenLiveSessionStatus as SessionStatus } from '../models/workzen-live-session.model';
import { User } from '../models/user.model';
import { OrganizationSetting } from '../models/organization.model';
import { Role } from '../types';
import { getAccessBlock } from '../utils/account-status';
import { createPkcePair } from '../utils/workzen-oauth';
import { decryptWorkzenSecret, encryptWorkzenSecret } from '../utils/workzen-secrets';
import { getRoleName } from './auth.service';
import { getTrackingAccess } from './tracking-access.service';
import * as adapter from './workzen-api.adapter';
import { startConnection, withWorkzenAccess } from './workzen-connection.service';
import { LiveScreensError, toLiveScreensError } from './workzen-live.errors';
import { withLiveScreensGrant } from './live-screens-entitlement.service';

/**
 * Live screens through WorkZen, owned by Flowtrium's side of the integration.
 *
 * What this module decides: whether a Flowtrium Owner may use live screens at all (the caller has already passed
 * authenticate, Owner-only and requireTrackingAccess), who the WorkZen link belongs to, which employees can be
 * named, and which sessions belong to which Owner and organization. What it never decides: whether a screen may be
 * watched. WorkZen decides that on every call and Flowtrium passes its answer through.
 *
 * Trust rules
 *  - The Owner identity sent to WorkZen (externalUserId) is the authenticated Flowtrium user id. Nothing about the
 *    Owner, the organization or a session comes from the request body or query except a Flowtrium employee id, which
 *    is checked against this organization and an ACTIVE WorkZen employee mapping before WorkZen is called.
 *  - Employee mappings come from WorkZen, the authority (the same rule attendance uses): an employee is mapped when
 *    WorkZen reports an ACTIVE mapping whose externalEmployeeId is exactly that Flowtrium user id, looked up with this
 *    organization's own connection token. The local workzen_employee_mappings table is not consulted: nothing in
 *    Flowtrium writes it, so relying on it hid every employee in production.
 *  - The PKCE verifier is created here, stored encrypted and used once. The approval URL is returned untouched.
 *  - Tickets, verifiers, tokens and approval URLs are never logged and never stored (tickets are not stored at all).
 *
 * Revocation is durable and local-first. Withdrawing a link or stopping a session first flips the Flowtrium rows
 * (so Flowtrium stops issuing tickets at once), then delivers the matching call to WorkZen. A delivery that fails
 * stays queued and is retried with capped backoff by the maintenance job until WorkZen accepts it.
 */

const MAX_BACKOFF_MS = 30_000;
const OPEN_LINK_STATUSES = [LinkStatus.PENDING, LinkStatus.ACTIVE, LinkStatus.REVOKING];

export type LiveRevokeReason =
  | 'OWNER_UNLINKED'
  | 'FEATURE_DISABLED'
  | 'LIVE_SCREENS_ACCESS_REVOKED'
  | 'WORKZEN_DISCONNECTED'
  | 'SCOPE_REMOVED'
  | 'CONNECTION_REPLACED'
  | 'OWNER_DEACTIVATED'
  | 'OWNER_ROLE_LOST'
  | 'TRACKING_ENTITLEMENT_LOST'
  | 'REVOKED_AT_WORKZEN'
  | 'VIEWER_STOPPED'
  | 'SESSION_EXPIRED'
  | 'EMPLOYEE_NOT_ELIGIBLE';

function backoffMs(attempts: number): number {
  return Math.min(1000 * 2 ** Math.min(attempts, 5), MAX_BACKOFF_MS);
}

function hasScope(granted: string | null, required: string): boolean {
  return (granted ?? '').split(/\s+/).includes(required);
}

/** Runs one WorkZen call with the organization's credentials and turns every failure into a LiveScreensError. */
async function remote<T>(orgId: string, call: (accessToken: string) => Promise<T>): Promise<T> {
  try {
    return await withWorkzenAccess(orgId, call);
  } catch (err) {
    throw toLiveScreensError(err) ?? err;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Employee mappings (WorkZen is the authority)

/** WorkZen's page-size ceiling for the employees endpoint, the same one Flowtrium's employee list uses. */
const MAPPING_PAGE_SIZE = 100;
/** A hard stop on paging, so a misbehaving response can never loop forever (100 pages = 10,000 employees). */
const MAPPING_MAX_PAGES = 100;

/** The Flowtrium user id an external employee id stands for, or null. Only the exact canonical form counts. */
function toEmployeeUserId(externalEmployeeId: string): number | null {
  if (!/^[1-9][0-9]{0,9}$/.test(externalEmployeeId)) return null;
  const id = Number(externalEmployeeId);
  return Number.isSafeInteger(id) ? id : null;
}

/**
 * Every Flowtrium user id that WorkZen reports as ACTIVELY mapped for this organization's connection. The access token
 * belongs to this organization's one connection, so WorkZen only ever answers for that connection. A failed call is
 * passed on as a LiveScreensError: nobody is listed rather than everybody.
 */
async function activeMappedUserIds(orgId: string): Promise<Set<number>> {
  const mapped = new Set<number>();
  for (let page = 1; page <= MAPPING_MAX_PAGES; page += 1) {
    const result = await remote(orgId, (token) => adapter.fetchEmployees(token, { page, limit: MAPPING_PAGE_SIZE }));
    const rows = Array.isArray(result?.data) ? result.data : [];
    for (const row of rows) {
      if (row?.status !== 'ACTIVE' || typeof row.externalEmployeeId !== 'string') continue;
      const id = toEmployeeUserId(row.externalEmployeeId);
      if (id !== null) mapped.add(id);
    }
    const totalPages = Number(result?.meta?.totalPages);
    if (rows.length === 0 || !Number.isFinite(totalPages) || page >= totalPages) break;
  }
  return mapped;
}

/** Whether WorkZen reports an ACTIVE mapping for exactly this Flowtrium user, through this organization's connection. */
async function hasActiveMapping(orgId: string, employeeUserId: number): Promise<boolean> {
  const externalEmployeeId = String(employeeUserId);
  const result = await remote(orgId, (token) =>
    adapter.fetchEmployees(token, { page: 1, limit: MAPPING_PAGE_SIZE, externalEmployeeId }),
  );
  const rows = Array.isArray(result?.data) ? result.data : [];
  return rows.some((row) => row?.externalEmployeeId === externalEmployeeId && row.status === 'ACTIVE');
}

// ---------------------------------------------------------------------------------------------------------------
// Connection

export interface LiveScreensStatus {
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  scopeGranted: boolean;
  link: LinkView;
}

export interface LinkView {
  state: 'NOT_LINKED' | 'PENDING' | 'ACTIVE' | 'REVOKING';
  linkedAt: Date | null;
  requestExpiresAt: Date | null;
}

async function requireUsableConnection(orgId: string): Promise<WorkzenConnection> {
  const row = await WorkzenConnection.findOne({ where: { organizationId: orgId } });
  if (!row || row.status !== WorkzenConnectionStatus.CONNECTED || !row.encryptedCredentials) {
    throw new LiveScreensError('WORKZEN_NOT_CONNECTED', 409, 'WorkZen is not connected for this organization.');
  }
  if (!hasScope(row.scopes, LIVE_SCREENS_SCOPE)) {
    throw new LiveScreensError('SCOPE_MISSING', 403, 'Reconnect WorkZen with live-screen permission.');
  }
  return row;
}

async function findOpenLink(orgId: string, userId: number): Promise<WorkzenViewerLink | null> {
  return WorkzenViewerLink.findOne({
    where: { organizationId: orgId, userId, status: { [Op.in]: OPEN_LINK_STATUSES } },
  });
}

function toLinkView(link: WorkzenViewerLink | null): LinkView {
  if (!link) return { state: 'NOT_LINKED', linkedAt: null, requestExpiresAt: null };
  const state = link.status === LinkStatus.ACTIVE ? 'ACTIVE' : link.status === LinkStatus.REVOKING ? 'REVOKING' : 'PENDING';
  return { state, linkedAt: link.linkedAt, requestExpiresAt: state === 'PENDING' ? link.requestExpiresAt : null };
}

export async function getLiveScreensStatus(orgId: string, ownerUserId: number): Promise<LiveScreensStatus> {
  const connection = await WorkzenConnection.findOne({ where: { organizationId: orgId } });
  const link = await findOpenLink(orgId, ownerUserId);
  return {
    enabled: isLiveScreensEnabled(),
    configured: isWorkzenOAuthConfigured(),
    connected: connection?.status === WorkzenConnectionStatus.CONNECTED,
    scopeGranted: Boolean(connection && hasScope(connection.scopes, LIVE_SCREENS_SCOPE)),
    link: toLinkView(link),
  };
}

/**
 * Starts an explicit, Owner-initiated reauthorisation that adds screens:live to the organization's WorkZen
 * connection. Nothing escalates a connection by itself: this is the only path, and a WorkZen owner still has to
 * approve the wider permission on WorkZen's own page. Returns the WorkZen authorisation URL.
 */
export async function startLiveScreensAuthorization(orgId: string, ownerUserId: number): Promise<string> {
  if (!isWorkzenOAuthConfigured()) {
    throw new LiveScreensError('WORKZEN_ERROR', 503, 'WorkZen integration is not configured.');
  }
  const row = await WorkzenConnection.findOne({ where: { organizationId: orgId } });
  if (!row || row.status === WorkzenConnectionStatus.DISCONNECTED) {
    throw new LiveScreensError('WORKZEN_NOT_CONNECTED', 409, 'Connect WorkZen first.');
  }
  const wanted = new Set<string>([
    ...getWorkzenOAuthConfig().scopes.split(/\s+/),
    ...(row.scopes ?? '').split(/\s+/),
    LIVE_SCREENS_SCOPE,
  ].filter(Boolean));
  return startConnection(ownerUserId, orgId, [...wanted].join(' '));
}

// ---------------------------------------------------------------------------------------------------------------
// Owner identity link

export interface LinkRequestResult {
  /** WorkZen's approval URL, exactly as WorkZen returned it. It carries a one-time secret: do not log or alter it. */
  approvalUrl: string;
  expiresAt: Date;
}

async function expireStalePending(orgId: string, userId: number): Promise<void> {
  await WorkzenViewerLink.update(
    { status: LinkStatus.EXPIRED, encryptedVerifier: null },
    { where: { organizationId: orgId, userId, status: LinkStatus.PENDING, requestExpiresAt: { [Op.lte]: new Date() } } },
  );
}

export async function requestOwnerLink(orgId: string, ownerUserId: number): Promise<LinkRequestResult> {
  const connection = await requireUsableConnection(orgId);
  const [owner, organization] = await Promise.all([
    User.findOne({ where: { id: ownerUserId, organizationId: orgId }, attributes: ['id', 'name', 'email'] }),
    OrganizationSetting.findByPk(orgId, { attributes: ['id', 'companyName'] }),
  ]);
  if (!owner || !organization) throw new LiveScreensError('NOT_ALLOWED', 403, 'Not allowed.');

  await expireStalePending(orgId, ownerUserId);
  const existing = await findOpenLink(orgId, ownerUserId);
  if (existing?.status === LinkStatus.ACTIVE) throw new LiveScreensError('ALREADY_LINKED', 409, 'Your WorkZen owner account is already linked.');
  if (existing?.status === LinkStatus.REVOKING) {
    throw new LiveScreensError('REVOCATION_PENDING', 409, 'The previous link is still being withdrawn. Try again in a moment.');
  }
  // A new request replaces an unused one. WorkZen also replaces earlier requests for the same user.
  if (existing?.status === LinkStatus.PENDING) {
    await existing.update({ status: LinkStatus.EXPIRED, encryptedVerifier: null });
  }

  const { verifier, challenge } = createPkcePair();
  const remoteRequest = await remote(orgId, (token) =>
    adapter.createViewerLinkRequest(token, {
      externalUserId: String(ownerUserId),
      externalUserLabel: `${owner.name} (${owner.email})`.slice(0, 200),
      externalOrganizationLabel: String(organization.companyName ?? 'Organization').slice(0, 200),
      codeChallenge: challenge,
    }),
  );

  const requestExpiresAt = new Date(remoteRequest.expiresAt);
  try {
    await WorkzenViewerLink.create({
      organizationId: orgId,
      connectionId: connection.id,
      userId: ownerUserId,
      status: LinkStatus.PENDING,
      workzenRequestId: remoteRequest.requestId,
      encryptedVerifier: encryptWorkzenSecret(verifier),
      requestExpiresAt: Number.isNaN(requestExpiresAt.getTime()) ? new Date(Date.now() + 10 * 60_000) : requestExpiresAt,
    });
  } catch (err) {
    // A concurrent request created the open link first (the unique index refuses a second one). The WorkZen request
    // made here is simply never completed. Any other failure is a real error and is passed on.
    if (err instanceof Error && err.name === 'SequelizeUniqueConstraintError') {
      throw new LiveScreensError('ALREADY_LINKED', 409, 'A link request is already in progress.');
    }
    throw err;
  }
  return { approvalUrl: remoteRequest.approvalUrl, expiresAt: requestExpiresAt };
}

/**
 * Finishes the link after the WorkZen owner approved it on WorkZen's page. The verifier never leaves the backend.
 * Returns the resulting link state; "not approved yet" leaves the request open so the Owner can try again.
 */
export async function completeOwnerLink(orgId: string, ownerUserId: number): Promise<LinkView> {
  const connection = await requireUsableConnection(orgId);

  const outcome = await sequelize.transaction(async (transaction): Promise<{ view: LinkView } | { failure: LiveScreensError }> => {
    const link = await WorkzenViewerLink.findOne({
      where: { organizationId: orgId, userId: ownerUserId, status: { [Op.in]: [LinkStatus.PENDING, LinkStatus.ACTIVE] } },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (!link) return { failure: new LiveScreensError('LINK_REQUIRED', 409, 'Start linking your WorkZen owner account first.') };
    if (link.status === LinkStatus.ACTIVE) return { view: toLinkView(link) };
    if (link.connectionId !== connection.id || !link.encryptedVerifier || !link.workzenRequestId) {
      await link.update({ status: LinkStatus.EXPIRED, encryptedVerifier: null }, { transaction });
      return { failure: new LiveScreensError('LINK_EXPIRED', 410, 'This link request has expired. Start again.') };
    }
    if (link.requestExpiresAt && link.requestExpiresAt.getTime() <= Date.now()) {
      await link.update({ status: LinkStatus.EXPIRED, encryptedVerifier: null }, { transaction });
      return { failure: new LiveScreensError('LINK_EXPIRED', 410, 'This link request has expired. Start again.') };
    }

    const verifier = decryptWorkzenSecret(link.encryptedVerifier);
    const requestId = link.workzenRequestId;
    try {
      await remote(orgId, (token) => adapter.completeViewerLinkRequest(token, requestId, verifier));
    } catch (err) {
      const failure = err instanceof LiveScreensError ? err : new LiveScreensError('WORKZEN_ERROR', 502, 'WorkZen could not complete the request.');
      // A request that WorkZen will never accept again is closed here. "Not approved yet" stays open.
      if (failure.code === 'LINK_EXPIRED' || failure.code === 'LINK_FAILED') {
        await link.update({ status: LinkStatus.EXPIRED, encryptedVerifier: null }, { transaction });
      }
      return { failure };
    }
    const now = new Date();
    await link.update(
      { status: LinkStatus.ACTIVE, encryptedVerifier: null, linkedAt: now, lastVerifiedAt: now, lastErrorCode: null },
      { transaction },
    );
    return { view: toLinkView(link) };
  });

  if ('failure' in outcome) throw outcome.failure;
  return outcome.view;
}

export async function getOwnerLink(orgId: string, ownerUserId: number): Promise<LinkView> {
  await expireStalePending(orgId, ownerUserId);
  return toLinkView(await findOpenLink(orgId, ownerUserId));
}

async function requireActiveLink(orgId: string, ownerUserId: number): Promise<WorkzenViewerLink> {
  const link = await WorkzenViewerLink.findOne({
    where: { organizationId: orgId, userId: ownerUserId, status: { [Op.in]: OPEN_LINK_STATUSES } },
  });
  if (!link || link.status === LinkStatus.PENDING) {
    throw new LiveScreensError('LINK_REQUIRED', 409, 'Link your WorkZen owner account first.');
  }
  if (link.status === LinkStatus.REVOKING) {
    throw new LiveScreensError('REVOCATION_PENDING', 409, 'Your WorkZen link is being withdrawn.');
  }
  const connection = await requireUsableConnection(orgId);
  if (link.connectionId !== connection.id) {
    throw new LiveScreensError('LINK_REQUIRED', 409, 'Link your WorkZen owner account first.');
  }
  return link;
}

// ---------------------------------------------------------------------------------------------------------------
// Revocation (durable, local first)

async function endSessionsLocally(linkId: string, reason: string): Promise<void> {
  await WorkzenLiveSession.update(
    { status: SessionStatus.ENDED, endedAt: new Date(), endReason: reason, nextStopAt: null },
    { where: { viewerLinkId: linkId, status: { [Op.in]: [SessionStatus.ACTIVE, SessionStatus.STOPPING] } } },
  );
}

async function finalizeLink(link: WorkzenViewerLink, reason: string, errorCode: string | null): Promise<void> {
  await link.update({
    status: LinkStatus.REVOKED,
    revokedAt: link.revokedAt ?? new Date(),
    revokeReason: link.revokeReason ?? reason,
    lastErrorCode: errorCode,
    nextRevokeAt: null,
    encryptedVerifier: null,
  });
  await endSessionsLocally(link.id, link.revokeReason ?? reason);
}

/** Codes after which a stop is moot: the session or the link is already gone at WorkZen, or no connection remains. */
const STOP_IS_MOOT = new Set(['SESSION_NOT_FOUND', 'SESSION_ENDED', 'LINK_REQUIRED', 'WORKZEN_NOT_CONNECTED', 'SCOPE_MISSING']);

async function flushSession(session: WorkzenLiveSession): Promise<boolean> {
  try {
    await remote(session.organizationId, (token) =>
      adapter.stopLiveSession(token, session.workzenSessionId, String(session.ownerUserId)),
    );
  } catch (err) {
    const live = toLiveScreensError(err);
    if (!live || !STOP_IS_MOOT.has(live.code)) {
      const attempts = session.stopAttempts + 1;
      await session.update({ stopAttempts: attempts, nextStopAt: new Date(Date.now() + backoffMs(attempts)) });
      return false;
    }
  }
  await session.update({
    status: SessionStatus.ENDED,
    endedAt: new Date(),
    endReason: session.endReason ?? 'VIEWER_STOPPED',
    nextStopAt: null,
  });
  return true;
}

/** Delivers a withdrawal to WorkZen. Returns true once the link is fully revoked. */
async function flushLink(link: WorkzenViewerLink): Promise<boolean> {
  const reason = link.revokeReason ?? 'OWNER_UNLINKED';
  const connection = await WorkzenConnection.findOne({ where: { id: link.connectionId } });
  if (!connection || connection.status !== WorkzenConnectionStatus.CONNECTED || !connection.encryptedCredentials) {
    // Nothing can be delivered. WorkZen ends the sessions itself when the connection closes.
    await finalizeLink(link, reason, 'NO_CONNECTION');
    return true;
  }
  try {
    await remote(link.organizationId, (token) => adapter.revokeViewerLink(token, String(link.userId)));
    await finalizeLink(link, reason, null);
    return true;
  } catch (err) {
    const live = toLiveScreensError(err);
    if (live && (live.code === 'WORKZEN_NOT_CONNECTED' || live.code === 'SCOPE_MISSING')) {
      await finalizeLink(link, reason, live.code);
      return true;
    }
    // The link could not be withdrawn. At least try to stop its sessions one by one, then retry later.
    const sessions = await WorkzenLiveSession.findAll({ where: { viewerLinkId: link.id, status: SessionStatus.STOPPING } });
    for (const session of sessions) await flushSession(session).catch(() => false);
    const attempts = link.revokeAttempts + 1;
    await link.update({
      revokeAttempts: attempts,
      nextRevokeAt: new Date(Date.now() + backoffMs(attempts)),
      lastErrorCode: live?.code ?? 'WORKZEN_ERROR',
    });
    return false;
  }
}

/**
 * Withdraws an Owner's link. The Flowtrium rows change first, in one transaction, so no new ticket or session can be
 * issued from this moment; then the withdrawal is delivered to WorkZen, which also ends the Owner's live sessions.
 */
export async function revokeOwnerLink(orgId: string, ownerUserId: number, reason: LiveRevokeReason): Promise<void> {
  const link = await findOpenLink(orgId, ownerUserId);
  if (!link) return;
  const now = new Date();

  if (link.status === LinkStatus.PENDING) {
    // Nothing is linked at WorkZen yet, and the request cannot be completed without the verifier.
    await link.update({ status: LinkStatus.EXPIRED, encryptedVerifier: null, revokedAt: now, revokeReason: reason });
    return;
  }
  if (link.status === LinkStatus.ACTIVE) {
    await sequelize.transaction(async (transaction) => {
      await link.update(
        { status: LinkStatus.REVOKING, revokeReason: reason, revokedAt: now, revokeAttempts: 0, nextRevokeAt: now },
        { transaction },
      );
      await WorkzenLiveSession.update(
        { status: SessionStatus.STOPPING, endReason: reason, nextStopAt: now },
        { where: { viewerLinkId: link.id, status: SessionStatus.ACTIVE }, transaction },
      );
    });
  }
  await flushLink(link);
}

/** Withdraws every open link of an organization (WorkZen disconnected, feature switched off). */
export async function endLiveScreensForOrganization(orgId: string, reason: LiveRevokeReason): Promise<void> {
  const links = await WorkzenViewerLink.findAll({ where: { organizationId: orgId, status: { [Op.in]: OPEN_LINK_STATUSES } } });
  for (const link of links) {
    try {
      await revokeOwnerLink(orgId, link.userId, reason);
    } catch {
      console.warn('[WorkZen live] a link could not be withdrawn immediately; it stays queued for retry');
    }
  }
}

/** Deliver only the durable revocation queue, never links created after a subsequent re-grant. */
export async function deliverOrganizationLiveRevocations(orgId: string): Promise<void> {
  const links = await WorkzenViewerLink.findAll({ where: { organizationId: orgId, status: LinkStatus.REVOKING } });
  for (const link of links) {
    await flushLink(link).catch(() => false);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Employees and sessions

export interface LiveEmployee {
  employeeId: number;
  displayName: string;
  availability: string;
}

export async function listLiveEmployees(orgId: string, ownerUserId: number): Promise<LiveEmployee[]> {
  await requireActiveLink(orgId, ownerUserId);
  const rows = await remote(orgId, (token) => adapter.fetchLiveEmployees(token, String(ownerUserId)));

  // Only active people of THIS organization whom WorkZen reports as ACTIVELY mapped can be named, whatever the live list
  // contains. Availability is passed through untouched, so an employee on an older desktop agent is still listed (as
  // APP_UPDATE_REQUIRED) instead of disappearing.
  const ids = rows.map((row) => toEmployeeUserId(row.externalEmployeeId)).filter((id): id is number => id !== null);
  if (ids.length === 0) return [];
  const [users, mapped] = await Promise.all([
    User.findAll({ where: { id: { [Op.in]: ids }, organizationId: orgId, status: 'ACTIVE' }, attributes: ['id', 'name'] }),
    activeMappedUserIds(orgId),
  ]);
  const names = new Map(users.map((user) => [user.id, user.name]));
  const result: LiveEmployee[] = [];
  for (const row of rows) {
    const id = toEmployeeUserId(row.externalEmployeeId);
    if (id === null || !names.has(id) || !mapped.has(id)) continue;
    result.push({ employeeId: id, displayName: names.get(id) ?? row.displayName ?? '', availability: row.availability });
  }
  return result;
}

export interface LiveSessionView {
  id: string;
  status: 'ACTIVE' | 'STOPPING' | 'ENDED';
  employee: { id: number; name: string };
  startedAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  endReason: string | null;
  indicatorConfirmed: boolean;
}

async function toSessionView(session: WorkzenLiveSession, indicatorConfirmed: boolean): Promise<LiveSessionView> {
  const employee = await User.findOne({ where: { id: session.employeeUserId, organizationId: session.organizationId }, attributes: ['id', 'name'] });
  return {
    id: session.id,
    status: session.status,
    employee: { id: session.employeeUserId, name: employee?.name ?? '' },
    startedAt: session.startedAt,
    expiresAt: session.expiresAt,
    endedAt: session.endedAt,
    endReason: session.endReason,
    indicatorConfirmed,
  };
}

/** A session id from the browser means nothing until it matches this organization AND this Owner. */
async function ownSession(orgId: string, ownerUserId: number, id: string): Promise<WorkzenLiveSession> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new LiveScreensError('SESSION_NOT_FOUND', 404, 'Live session not found.');
  const session = await WorkzenLiveSession.findOne({ where: { id, organizationId: orgId, ownerUserId } });
  if (!session) throw new LiveScreensError('SESSION_NOT_FOUND', 404, 'Live session not found.');
  return session;
}

async function markEnded(session: WorkzenLiveSession, reason: string): Promise<void> {
  await session.update({ status: SessionStatus.ENDED, endedAt: session.endedAt ?? new Date(), endReason: session.endReason ?? reason, nextStopAt: null });
}

export async function startLiveSession(orgId: string, ownerUserId: number, employeeUserId: number): Promise<LiveSessionView> {
  if (!Number.isInteger(employeeUserId) || employeeUserId <= 0) {
    throw new LiveScreensError('INVALID_REQUEST', 400, 'A valid employee is required.');
  }
  const link = await requireActiveLink(orgId, ownerUserId);
  const connection = await requireUsableConnection(orgId);

  // The employee must be an active member of THIS organization (checked locally first, so another tenant's id never
  // reaches WorkZen) and actively mapped at WorkZen through this organization's connection.
  const employee = await User.findOne({ where: { id: employeeUserId, organizationId: orgId }, attributes: ['id', 'name', 'status'] });
  const mapped = employee && employee.status === 'ACTIVE' ? await hasActiveMapping(orgId, employeeUserId) : false;
  if (!employee || !mapped) {
    throw new LiveScreensError('EMPLOYEE_NOT_AVAILABLE', 404, 'This employee is not available for live viewing.');
  }

  const started = await remote(orgId, (token) =>
    adapter.startLiveSession(token, { externalUserId: String(ownerUserId), externalEmployeeId: String(employeeUserId) }),
  );

  const existing = await WorkzenLiveSession.findOne({ where: { connectionId: connection.id, workzenSessionId: started.session.id } });
  if (existing) {
    if (existing.viewerLinkId !== link.id || existing.ownerUserId !== ownerUserId || existing.organizationId !== orgId) {
      throw new LiveScreensError('SESSION_IN_USE', 409, 'A live session is already running for this employee.');
    }
    return toSessionView(existing, started.session.indicator.confirmed);
  }

  // WorkZen's timestamps are trusted for display only. An unparseable one falls back to a sane local value rather
  // than writing an invalid date (which the database would refuse).
  const startedAt = new Date(started.session.startedAt);
  const expiresAt = new Date(started.session.expiresAt);
  try {
    const created = await WorkzenLiveSession.create({
      organizationId: orgId,
      connectionId: connection.id,
      viewerLinkId: link.id,
      ownerUserId,
      employeeUserId,
      workzenSessionId: started.session.id,
      status: SessionStatus.ACTIVE,
      startedAt: Number.isNaN(startedAt.getTime()) ? new Date() : startedAt,
      expiresAt: Number.isNaN(expiresAt.getTime()) ? new Date(Date.now() + 15 * 60_000) : expiresAt,
    });
    return await toSessionView(created, started.session.indicator.confirmed);
  } catch (err) {
    // A session exists at WorkZen that Flowtrium could not record. Stop it rather than leave it unaccounted for.
    await remote(orgId, (token) => adapter.stopLiveSession(token, started.session.id, String(ownerUserId))).catch(() => undefined);
    throw err;
  }
}

export async function getLiveSession(orgId: string, ownerUserId: number, id: string): Promise<LiveSessionView> {
  const session = await ownSession(orgId, ownerUserId, id);
  if (session.status !== SessionStatus.ACTIVE) return toSessionView(session, false);
  if (session.expiresAt.getTime() <= Date.now()) {
    await markEnded(session, 'SESSION_EXPIRED');
    return toSessionView(session, false);
  }
  await requireActiveLink(orgId, ownerUserId);
  const live = await remote(orgId, (token) => adapter.fetchLiveSession(token, session.workzenSessionId, String(ownerUserId)));
  if (live.status !== 'ACTIVE') {
    await markEnded(session, live.terminationReason ?? 'SESSION_ENDED');
    return toSessionView(session, false);
  }
  return toSessionView(session, live.indicator.confirmed);
}

export interface LiveTicket {
  ticket: string;
  expiresAt: string;
  /** Where the browser connects. It sends {"type":"authenticate","ticket":...} as its first message. */
  websocketUrl: string;
}

function websocketUrlFor(path: string): string {
  const base = new URL(getWorkzenOAuthConfig().apiBaseUrl);
  return `${base.protocol === 'https:' ? 'wss:' : 'ws:'}//${base.host}${path}`;
}

/**
 * A viewer ticket for the browser's direct connection to WorkZen. Refused here, before WorkZen is asked for one,
 * unless the session is this Owner's, still ACTIVE, and WorkZen reports the employee's indicator as confirmed.
 */
export async function issueViewerTicket(orgId: string, ownerUserId: number, id: string): Promise<LiveTicket> {
  const session = await ownSession(orgId, ownerUserId, id);
  const link = await requireActiveLink(orgId, ownerUserId);
  if (session.viewerLinkId !== link.id) throw new LiveScreensError('SESSION_NOT_FOUND', 404, 'Live session not found.');
  if (session.status === SessionStatus.STOPPING) throw new LiveScreensError('SESSION_STOPPING', 409, 'This live session is being stopped.');
  if (session.status !== SessionStatus.ACTIVE) throw new LiveScreensError('SESSION_ENDED', 409, 'This live session has ended.');
  if (session.expiresAt.getTime() <= Date.now()) {
    await markEnded(session, 'SESSION_EXPIRED');
    throw new LiveScreensError('SESSION_ENDED', 409, 'This live session has ended.');
  }

  const live = await remote(orgId, (token) => adapter.fetchLiveSession(token, session.workzenSessionId, String(ownerUserId)));
  if (live.status !== 'ACTIVE') {
    await markEnded(session, live.terminationReason ?? 'SESSION_ENDED');
    throw new LiveScreensError('SESSION_ENDED', 409, 'This live session has ended.');
  }
  if (!live.indicator.confirmed) {
    throw new LiveScreensError('INDICATOR_NOT_CONFIRMED', 409, 'Waiting for the employee\'s screen indicator to appear.');
  }

  const issued = await remote(orgId, (token) => adapter.issueLiveTicket(token, session.workzenSessionId, String(ownerUserId)));
  return { ticket: issued.ticket, expiresAt: issued.expiresAt, websocketUrl: websocketUrlFor(issued.websocketPath) };
}

export async function stopLiveSession(orgId: string, ownerUserId: number, id: string): Promise<LiveSessionView> {
  const session = await ownSession(orgId, ownerUserId, id);
  if (session.status === SessionStatus.ENDED) return toSessionView(session, false);
  if (session.status === SessionStatus.ACTIVE) {
    await session.update({ status: SessionStatus.STOPPING, endReason: 'VIEWER_STOPPED', nextStopAt: new Date() });
  }
  await flushSession(session);
  await session.reload();
  return toSessionView(session, false);
}

// ---------------------------------------------------------------------------------------------------------------
// Maintenance: continuity and delivery. Called on a fixed timer (see jobs/workzen-live-screens.job.ts).

export interface MaintenanceSummary {
  linksRevoked: number;
  sessionsEnded: number;
  deliveriesRetried: number;
}

/** Why an ACTIVE link may no longer exist, from Flowtrium's own current state. Null means it is still allowed. */
async function ineligibilityReason(link: WorkzenViewerLink, enabled: boolean): Promise<LiveRevokeReason | null> {
  if (!enabled) return 'FEATURE_DISABLED';

  const connection = await WorkzenConnection.findOne({ where: { organizationId: link.organizationId } });
  if (!connection || connection.status !== WorkzenConnectionStatus.CONNECTED || !connection.encryptedCredentials) return 'WORKZEN_DISCONNECTED';
  if (connection.id !== link.connectionId) return 'CONNECTION_REPLACED';
  if (!hasScope(connection.scopes, LIVE_SCREENS_SCOPE)) return 'SCOPE_REMOVED';

  const user = await User.findByPk(link.userId, {
    attributes: ['id', 'email', 'roleId', 'status', 'organizationId', 'deletionScheduledFor'],
    include: [{ model: OrganizationSetting, attributes: ['status', 'deletionScheduledFor'] }],
  });
  if (!user || user.organizationId !== link.organizationId || getAccessBlock(user)) return 'OWNER_DEACTIVATED';

  const role = await getRoleName(user);
  if (role !== Role.OWNER) return 'OWNER_ROLE_LOST';
  if (!(await getTrackingAccess(link.organizationId, role)).effective) return 'TRACKING_ENTITLEMENT_LOST';
  return null;
}

/**
 * An ACTIVE session whose employee can no longer be viewed from Flowtrium's side is stopped. A WorkZen answer that the
 * mapping is no longer ACTIVE stops it; a WorkZen call that fails is thrown, so the pass leaves the session for the
 * next check instead of guessing. Lease renewal also requires these checks to succeed, so a mapping outage cannot
 * keep an existing stream alive indefinitely even when the renewal endpoint remains reachable.
 */
async function sessionStillAllowed(session: WorkzenLiveSession): Promise<LiveRevokeReason | null> {
  if (session.expiresAt.getTime() <= Date.now()) return 'SESSION_EXPIRED';
  const employee = await User.findOne({ where: { id: session.employeeUserId, organizationId: session.organizationId }, attributes: ['id', 'status'] });
  if (!employee || employee.status !== 'ACTIVE') return 'EMPLOYEE_NOT_ELIGIBLE';
  // The session was started through this organization's connection. Only that connection may confirm its mapping: if the
  // connection was replaced or disconnected, the session has no valid authority left and is stopped.
  const connection = await WorkzenConnection.findOne({
    where: { organizationId: session.organizationId },
    attributes: ['id', 'status', 'encryptedCredentials'],
  });
  if (!connection || connection.id !== session.connectionId || connection.status !== WorkzenConnectionStatus.CONNECTED || !connection.encryptedCredentials) {
    return 'EMPLOYEE_NOT_ELIGIBLE';
  }
  return (await hasActiveMapping(session.organizationId, session.employeeUserId)) ? null : 'EMPLOYEE_NOT_ELIGIBLE';
}

export async function runLiveScreensMaintenance(now = new Date()): Promise<MaintenanceSummary> {
  const summary: MaintenanceSummary = { linksRevoked: 0, sessionsEnded: 0, deliveriesRetried: 0 };
  const enabled = isLiveScreensEnabled();

  // 1. Unused link requests expire.
  await WorkzenViewerLink.update(
    { status: LinkStatus.EXPIRED, encryptedVerifier: null },
    { where: { status: LinkStatus.PENDING, requestExpiresAt: { [Op.lte]: now } } },
  );

  // 2. Every ACTIVE link is re-checked against Flowtrium's own state, and now and then against WorkZen's.
  const active = await WorkzenViewerLink.findAll({ where: { status: LinkStatus.ACTIVE }, limit: 500 });
  for (const link of active) {
    try {
      let reason = await ineligibilityReason(link, enabled);
      if (!reason) {
        // Renew the lease. WorkZen ends every session of a link whose lease lapses, so this one call is both the
        // keep-alive and the check that WorkZen still knows the link. It runs on every pass (at most 15 s apart).
        try {
          await withLiveScreensGrant(link.organizationId, async () => {
            const current = await WorkzenViewerLink.findOne({ where: { id: link.id, status: LinkStatus.ACTIVE } });
            if (!current) return;
            // WorkZen's stream revalidation does not recheck employee mappings. Vouch for the link only while every
            // open session has current eligibility. Include pending stops so a failed stop cannot bypass this gate
            // on the next pass. A failed mapping read throws before renewal, leaving remote lease expiry as backstop.
            const openSessions = await WorkzenLiveSession.findAll({
              where: { viewerLinkId: link.id, status: { [Op.in]: [SessionStatus.ACTIVE, SessionStatus.STOPPING] } },
            });
            for (const session of openSessions) {
              if (await sessionStillAllowed(session)) return;
            }
            await remote(link.organizationId, (token) => adapter.renewViewerLink(token, String(link.userId)));
            await current.update({ lastVerifiedAt: now });
          });
        } catch (err) {
          const live = toLiveScreensError(err);
          if (live?.code === 'LIVE_SCREENS_DISABLED') reason = 'LIVE_SCREENS_ACCESS_REVOKED';
          // WorkZen no longer knows the link, or its owner there is no longer an owner: it is gone for good.
          if (live && (live.code === 'LINK_REQUIRED' || live.code === 'WORKZEN_OWNER_REQUIRED')) reason = 'REVOKED_AT_WORKZEN';
          // Anything else (WorkZen unreachable or busy): the link stays. If renewals keep failing, the lease lapses at
          // WorkZen on its own, and WorkZen ends the sessions without needing to hear from Flowtrium.
        }
      }
      if (reason) {
        await revokeOwnerLink(link.organizationId, link.userId, reason);
        summary.linksRevoked += 1;
      }
    } catch {
      console.warn('[WorkZen live] a link check failed and will be retried on the next pass');
    }
  }

  // 3. Withdrawals that WorkZen has not yet accepted are delivered again.
  const revoking = await WorkzenViewerLink.findAll({
    where: { status: LinkStatus.REVOKING, nextRevokeAt: { [Op.lte]: now } },
    limit: 200,
  });
  for (const link of revoking) {
    try {
      summary.deliveriesRetried += 1;
      await flushLink(link);
    } catch {
      console.warn('[WorkZen live] a withdrawal could not be delivered and will be retried');
    }
  }

  // 4. Sessions: expired or no-longer-eligible ones are stopped; stops that were not delivered are retried.
  const sessions = await WorkzenLiveSession.findAll({ where: { status: SessionStatus.ACTIVE }, limit: 500 });
  for (const session of sessions) {
    try {
      const reason = await sessionStillAllowed(session);
      if (!reason) continue;
      if (reason === 'SESSION_EXPIRED') {
        await markEnded(session, reason);
      } else {
        await session.update({ status: SessionStatus.STOPPING, endReason: reason, nextStopAt: now });
        await flushSession(session);
      }
      summary.sessionsEnded += 1;
    } catch {
      console.warn('[WorkZen live] a session check failed and will be retried on the next pass');
    }
  }
  const stopping = await WorkzenLiveSession.findAll({
    where: { status: SessionStatus.STOPPING, nextStopAt: { [Op.lte]: now } },
    limit: 200,
  });
  for (const session of stopping) {
    try {
      summary.deliveriesRetried += 1;
      if (await flushSession(session)) summary.sessionsEnded += 1;
    } catch {
      console.warn('[WorkZen live] a stop could not be delivered and will be retried');
    }
  }

  return summary;
}
