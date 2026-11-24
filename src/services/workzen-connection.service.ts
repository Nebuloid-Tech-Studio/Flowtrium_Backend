import { Op } from 'sequelize';
import sequelize from '../config/database';
import { getWorkzenOAuthConfig, isWorkzenOAuthConfigured } from '../config/workzen.config';
import { WorkzenConnection, WorkzenConnectionStatus } from '../models/workzen-connection.model';
import { WorkzenOAuthState } from '../models/workzen-oauth-state.model';
import { WorkzenEmployeeMapping } from '../models/workzen-employee-mapping.model';
import { WorkzenWebhookSubscription } from '../models/workzen-webhook-subscription.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { buildAuthorizeUrl, createOAuthState, createPkcePair, hashOAuthState } from '../utils/workzen-oauth';
import { decryptWorkzenSecret, encryptWorkzenSecret } from '../utils/workzen-secrets';
import { WORKZEN_EVENT_TYPES } from '../utils/workzen-webhook';
import * as adapter from './workzen-api.adapter';
import { WorkzenApiError } from './workzen-api.adapter';

const STATE_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_BUFFER_MS = 60 * 1000;

/** Fixed reason codes. Callers show or redirect with these; raw provider text never leaves the service. */
export type WorkzenFlowReason =
  | 'not_configured'
  | 'invalid_state'
  | 'expired_state'
  | 'invalid_code'
  | 'not_authorized'
  | 'organization_binding_mismatch'
  | 'workzen_organization_already_linked'
  | 'connection_inactive'
  | 'client_rejected'
  | 'provider_unavailable'
  | 'provider_error'
  | 'not_connected'
  | 'reauth_required'
  | 'insufficient_scope'
  | 'employee_not_mapped'
  | 'rate_limited'
  | 'revocation_failed';

/** Carries a fixed reason and WorkZen's requestId (for logs only). */
export class WorkzenFlowError extends Error {
  constructor(
    public readonly reason: WorkzenFlowReason,
    public readonly requestId: string | null = null,
    public readonly retryAfterMs: number | null = null,
    /** WorkZen's own error code, kept so live screens can give a precise safe message. Never shown raw. */
    public readonly workzenCode: string | null = null,
  ) {
    super(reason);
    this.name = 'WorkzenFlowError';
  }
}

interface StoredCredentials {
  accessToken: string;
  refreshToken: string | null;
  scope: string | null;
}

function readCredentials(connection: WorkzenConnection): StoredCredentials {
  if (!connection.encryptedCredentials) throw new WorkzenFlowError('not_connected');
  return JSON.parse(decryptWorkzenSecret(connection.encryptedCredentials)) as StoredCredentials;
}

function hasScope(granted: string | null, required: string): boolean {
  return (granted ?? '').split(/\s+/).includes(required);
}

/** Maps a provider failure during the callback to a fixed reason. */
function reasonForExchange(err: unknown): WorkzenFlowReason {
  if (!(err instanceof WorkzenApiError)) return 'provider_error';
  switch (err.kind) {
    case 'INVALID_GRANT': return 'invalid_code';
    case 'INVALID_CLIENT': return 'client_rejected';
    case 'NETWORK':
    case 'TIMEOUT':
    case 'HTTP_ERROR':
    case 'RATE_LIMITED': return 'provider_unavailable';
    default: return 'provider_error';
  }
}

/** Revocation of tokens we must not keep (for example a mismatched binding). Best effort, never logs tokens. */
async function discardTokens(tokens: adapter.WorkzenTokenSet): Promise<void> {
  try {
    if (tokens.refreshToken) await adapter.revokeRemote(tokens.refreshToken, 'refresh_token');
    else await adapter.revokeRemote(tokens.accessToken, 'access_token');
  } catch (err) {
    console.warn(`[WorkZen] could not revoke rejected tokens (${err instanceof WorkzenApiError ? err.kind : 'error'})`);
  }
}

/** Starts the authorisation. The Flowtrium organization is bound into the request and the stored state. */
export async function startConnection(userId: number, orgId: string, scopeOverride?: string): Promise<string> {
  if (!isWorkzenOAuthConfigured()) throw new WorkzenFlowError('not_configured');
  const config = getWorkzenOAuthConfig();

  const { state, stateHash } = createOAuthState();
  const { verifier, challenge } = createPkcePair();

  await WorkzenOAuthState.destroy({ where: { expiresAt: { [Op.lt]: new Date() } } });
  await WorkzenOAuthState.create({
    stateHash,
    organizationId: orgId,
    userId,
    encryptedVerifier: encryptWorkzenSecret(verifier),
    expiresAt: new Date(Date.now() + STATE_TTL_MS),
  });

  return buildAuthorizeUrl(config, state, challenge, orgId, scopeOverride);
}

/** Consumes a state in one UPDATE, so a replayed or duplicated callback finds nothing to consume. */
async function consumeState(state: string): Promise<WorkzenOAuthState> {
  const now = new Date();
  const stateHash = hashOAuthState(state);
  const [count, rows] = await WorkzenOAuthState.update(
    { consumedAt: now },
    { where: { stateHash, consumedAt: null, expiresAt: { [Op.gt]: now } }, returning: true },
  );
  if (count === 0 || rows.length === 0) {
    const existing = await WorkzenOAuthState.findOne({ where: { stateHash } });
    const expired = existing && !existing.consumedAt && existing.expiresAt <= now;
    throw new WorkzenFlowError(expired ? 'expired_state' : 'invalid_state');
  }
  return rows[0];
}

/**
 * Finishes the authorisation. Credentials are stored only after WorkZen confirms the connection is for
 * the same Flowtrium organization and is active. Any tokens that fail those checks are revoked, not kept.
 */
export async function completeConnection(code: string | undefined, state: string | undefined): Promise<{ orgId: string }> {
  if (!state) throw new WorkzenFlowError('invalid_state');
  if (!code) throw new WorkzenFlowError('invalid_code');

  const pending = await consumeState(state);

  // The callback is public, so re-check at completion that the user who started the connection
  // still belongs to this organization and is still its Owner.
  const starter = await User.findByPk(pending.userId, { attributes: ['id', 'organizationId', 'roleId'] });
  const starterRole = starter ? await Role.findByPk(starter.roleId, { attributes: ['name'] }) : null;
  if (!starter || starter.organizationId !== pending.organizationId || starterRole?.name.toUpperCase() !== 'OWNER') {
    throw new WorkzenFlowError('not_authorized');
  }

  const verifier = decryptWorkzenSecret(pending.encryptedVerifier);

  let tokens: adapter.WorkzenTokenSet;
  try {
    tokens = await adapter.exchangeAuthorizationCode(code, verifier, pending.organizationId);
  } catch (err) {
    throw new WorkzenFlowError(reasonForExchange(err), err instanceof WorkzenApiError ? err.requestId : null);
  }

  const wz = tokens.connection;
  if (!wz) {
    await discardTokens(tokens);
    throw new WorkzenFlowError('provider_error');
  }
  // WorkZen echoes the external id back. It must be exactly the organization this request was made for.
  if (wz.externalOrganizationId !== pending.organizationId) {
    await discardTokens(tokens);
    throw new WorkzenFlowError('organization_binding_mismatch');
  }
  if (wz.status !== 'ACTIVE') {
    await discardTokens(tokens);
    throw new WorkzenFlowError('connection_inactive');
  }
  // One WorkZen organization must not be linked to two Flowtrium organizations at once.
  const elsewhere = await WorkzenConnection.findOne({
    where: {
      workzenOrganizationId: wz.organizationId,
      organizationId: { [Op.ne]: pending.organizationId },
      status: { [Op.in]: [WorkzenConnectionStatus.CONNECTED, WorkzenConnectionStatus.REAUTH_REQUIRED, WorkzenConnectionStatus.REVOCATION_PENDING] },
    },
    attributes: ['id'],
  });
  if (elsewhere) {
    await discardTokens(tokens);
    throw new WorkzenFlowError('workzen_organization_already_linked');
  }

  const credentials: StoredCredentials = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    scope: tokens.scope,
  };
  const values = {
    status: WorkzenConnectionStatus.CONNECTED,
    workzenOrganizationId: wz.organizationId,
    // WorkZen's token response does not include a display name, so none is stored.
    workzenOrganizationName: null,
    scopes: tokens.scope,
    encryptedCredentials: encryptWorkzenSecret(JSON.stringify(credentials)),
    accessTokenExpiresAt: tokens.expiresAt,
    connectedByUserId: pending.userId,
    connectedAt: new Date(),
    disconnectedAt: null,
    lastErrorCode: null,
  };

  let row = await WorkzenConnection.findOne({ where: { organizationId: pending.organizationId } });
  if (row) {
    // A different WorkZen organization makes the previous employee mappings meaningless.
    if (row.workzenOrganizationId && row.workzenOrganizationId !== wz.organizationId) {
      await WorkzenEmployeeMapping.destroy({ where: { connectionId: row.id } });
      await WorkzenWebhookSubscription.destroy({ where: { connectionId: row.id } });
    }
    await row.update(values);
  } else {
    row = await WorkzenConnection.create({ ...values, organizationId: pending.organizationId });
  }

  await ensureWebhookSubscription(row, tokens.accessToken, tokens.scope);
  return { orgId: pending.organizationId };
}

/**
 * Creates the webhook subscription for this connection, if WorkZen's public URL is configured and the
 * token carries webhooks:manage. A failure leaves the connection connected and records a code.
 */
async function ensureWebhookSubscription(row: WorkzenConnection, accessToken: string, scope: string | null): Promise<void> {
  const config = getWorkzenOAuthConfig();
  if (!config.webhookPublicUrl || !hasScope(scope, 'webhooks:manage')) return;
  // A reconnect keeps the existing subscription and its secret. WorkZen refuses a duplicate URL.
  if (await WorkzenWebhookSubscription.findOne({ where: { connectionId: row.id }, attributes: ['id'] })) return;
  try {
    const created = await adapter.createWebhookSubscription(accessToken, {
      url: `${config.webhookPublicUrl}/api/integrations/workzen/webhook/${row.id}`,
      eventTypes: WORKZEN_EVENT_TYPES,
    });
    await WorkzenWebhookSubscription.create({
      connectionId: row.id,
      organizationId: row.organizationId,
      workzenSubscriptionId: created.data.subscription.id,
      encryptedSecret: encryptWorkzenSecret(created.data.secret),
      lastSequence: '0',
    });
  } catch (err) {
    console.warn(`[WorkZen] webhook subscription not created (${err instanceof WorkzenApiError ? err.kind : 'error'})`);
    await row.update({ lastErrorCode: 'WEBHOOK_SUBSCRIPTION_FAILED' });
  }
}

export interface WorkzenStatusView {
  configured: boolean;
  connected: boolean;
  status: WorkzenConnectionStatus | null;
  workzenOrganizationName: string | null;
  workzenOrganizationLinked: boolean;
  webhookActive: boolean;
  connectedAt: Date | null;
  lastSuccessfulSyncAt: Date | null;
  syncStatus: string | null;
  lastErrorCode: string | null;
}

/** Safe to return to the browser: never contains tokens, scopes, secrets or WorkZen's internal ids. */
export async function getConnectionStatus(orgId: string): Promise<WorkzenStatusView> {
  const row = await WorkzenConnection.findOne({ where: { organizationId: orgId } });
  const webhook = row ? await WorkzenWebhookSubscription.findOne({ where: { connectionId: row.id }, attributes: ['id'] }) : null;
  return {
    configured: isWorkzenOAuthConfigured(),
    connected: row?.status === WorkzenConnectionStatus.CONNECTED,
    status: row?.status ?? null,
    workzenOrganizationName: row?.workzenOrganizationName ?? null,
    workzenOrganizationLinked: Boolean(row?.workzenOrganizationId),
    webhookActive: Boolean(webhook),
    connectedAt: row?.connectedAt ?? null,
    lastSuccessfulSyncAt: row?.lastSuccessfulSyncAt ?? null,
    syncStatus: row?.syncStatus ?? null,
    lastErrorCode: row?.lastErrorCode ?? null,
  };
}

/** Marks the connection as needing the user to connect again, and removes its local credentials. */
async function invalidateCredentials(row: WorkzenConnection, code: string): Promise<never> {
  await row.update({
    status: WorkzenConnectionStatus.REAUTH_REQUIRED,
    encryptedCredentials: null,
    accessTokenExpiresAt: null,
    lastErrorCode: code,
  });
  throw new WorkzenFlowError('reauth_required');
}

/**
 * Refreshes under a row lock. WorkZen rotates refresh tokens and treats a second use as theft, so two
 * parallel requests must never both refresh: the second waits, sees the new token and uses it.
 * Reuse, invalid grant or revocation at WorkZen means the local credentials are dead and are removed.
 * Failures are returned from the transaction and thrown afterwards, so that removal is committed.
 */
async function refreshNow(orgId: string, staleAccessToken: string): Promise<string> {
  const outcome = await sequelize.transaction(async (transaction): Promise<{ token: string } | { failure: WorkzenFlowError }> => {
    const row = await WorkzenConnection.findOne({ where: { organizationId: orgId }, lock: transaction.LOCK.UPDATE, transaction });
    if (row?.status === WorkzenConnectionStatus.REAUTH_REQUIRED) return { failure: new WorkzenFlowError('reauth_required') };
    if (!row || row.status !== WorkzenConnectionStatus.CONNECTED) return { failure: new WorkzenFlowError('not_connected') };

    const credentials = readCredentials(row);
    if (credentials.accessToken !== staleAccessToken) return { token: credentials.accessToken };

    const invalidate = async (code: string) => {
      await row.update({
        status: WorkzenConnectionStatus.REAUTH_REQUIRED,
        encryptedCredentials: null,
        accessTokenExpiresAt: null,
        lastErrorCode: code,
      }, { transaction });
      return { failure: new WorkzenFlowError('reauth_required') };
    };
    if (!credentials.refreshToken) return invalidate('TOKEN_EXPIRED');

    try {
      const tokens = await adapter.refreshAccessToken(credentials.refreshToken);
      await row.update({
        encryptedCredentials: encryptWorkzenSecret(JSON.stringify({
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken ?? credentials.refreshToken,
          scope: tokens.scope ?? credentials.scope,
        } satisfies StoredCredentials)),
        accessTokenExpiresAt: tokens.expiresAt,
        lastErrorCode: null,
      }, { transaction });
      return { token: tokens.accessToken };
    } catch (err) {
      if (!(err instanceof WorkzenApiError)) throw err;
      if (err.kind === 'REFRESH_TOKEN_REUSED' || err.kind === 'INVALID_GRANT' || err.kind === 'CONNECTION_REVOKED') {
        console.warn(`[WorkZen] refresh refused: ${err.kind}${err.requestId ? ` requestId=${err.requestId}` : ''}`);
        return invalidate(err.kind);
      }
      if (err.kind === 'INVALID_CLIENT') return { failure: new WorkzenFlowError('client_rejected', err.requestId) };
      return { failure: new WorkzenFlowError('provider_unavailable', err.requestId, err.retryAfterMs) };
    }
  });
  if ('failure' in outcome) throw outcome.failure;
  return outcome.token;
}

/** Returns an access token for this organization, refreshing it when it is close to expiry. */
export async function getValidAccessToken(orgId: string): Promise<string> {
  const row = await WorkzenConnection.findOne({ where: { organizationId: orgId } });
  if (row?.status === WorkzenConnectionStatus.REAUTH_REQUIRED) throw new WorkzenFlowError('reauth_required');
  if (!row || row.status !== WorkzenConnectionStatus.CONNECTED) throw new WorkzenFlowError('not_connected');

  const credentials = readCredentials(row);
  const expiresSoon = row.accessTokenExpiresAt !== null
    && row.accessTokenExpiresAt.getTime() - Date.now() < TOKEN_REFRESH_BUFFER_MS;
  if (!expiresSoon) return credentials.accessToken;
  return refreshNow(orgId, credentials.accessToken);
}

function mapDataFailure(err: unknown): WorkzenFlowError {
  if (!(err instanceof WorkzenApiError)) return new WorkzenFlowError('provider_error');
  switch (err.kind) {
    case 'INSUFFICIENT_SCOPE': return new WorkzenFlowError('insufficient_scope', err.requestId, null, err.workzenCode);
    case 'EMPLOYEE_NOT_MAPPED': return new WorkzenFlowError('employee_not_mapped', err.requestId, null, err.workzenCode);
    case 'RATE_LIMITED': return new WorkzenFlowError('rate_limited', err.requestId, err.retryAfterMs, err.workzenCode);
    case 'NETWORK':
    case 'TIMEOUT':
    case 'HTTP_ERROR':
    case 'INVALID_RESPONSE': return new WorkzenFlowError('provider_unavailable', err.requestId, null, err.workzenCode);
    case 'INVALID_CLIENT': return new WorkzenFlowError('client_rejected', err.requestId, null, err.workzenCode);
    default: return new WorkzenFlowError('provider_error', err.requestId, null, err.workzenCode);
  }
}

/**
 * Runs one WorkZen read for this organization. If the access token has expired or been rejected, it
 * refreshes once and tries again. A refresh that WorkZen refuses ends with reauth_required, and the
 * local credentials are removed. Other failures are returned as fixed reasons.
 */
export async function withWorkzenAccess<T>(orgId: string, call: (accessToken: string) => Promise<T>): Promise<T> {
  const token = await getValidAccessToken(orgId);
  try {
    return await call(token);
  } catch (err) {
    const retryable = err instanceof WorkzenApiError
      && (err.kind === 'ACCESS_TOKEN_EXPIRED' || err.kind === 'ACCESS_TOKEN_REJECTED');
    if (!retryable) {
      if (err instanceof WorkzenApiError && err.kind === 'CONNECTION_REVOKED') {
        const row = await WorkzenConnection.findOne({ where: { organizationId: orgId } });
        if (row) await invalidateCredentials(row, err.kind);
      }
      throw mapDataFailure(err);
    }
    const fresh = await refreshNow(orgId, token);
    try {
      return await call(fresh);
    } catch (again) {
      const rejected = again instanceof WorkzenApiError
        && (again.kind === 'ACCESS_TOKEN_REJECTED' || again.kind === 'ACCESS_TOKEN_EXPIRED' || again.kind === 'CONNECTION_REVOKED');
      if (rejected) {
        const row = await WorkzenConnection.findOne({ where: { organizationId: orgId } });
        if (row) await invalidateCredentials(row, again.kind);
      }
      throw mapDataFailure(again);
    }
  }
}

/**
 * Disconnects the organization. Order matters: the webhook subscription is removed while the token
 * still works, then the token is revoked at WorkZen, and only then are local credentials deleted.
 * If WorkZen cannot confirm revocation, credentials are kept and the state is REVOCATION_PENDING, so
 * the next disconnect retries it. Revocation is idempotent at WorkZen, so retries are safe.
 */
export async function disconnectConnection(orgId: string): Promise<void> {
  const row = await WorkzenConnection.findOne({ where: { organizationId: orgId } });
  if (!row || row.status === WorkzenConnectionStatus.DISCONNECTED) throw new WorkzenFlowError('not_connected');

  // Live screens end first, while the credentials still work: links are withdrawn and sessions stopped at WorkZen.
  // Never blocks the disconnect. Anything that cannot be delivered is finished locally, because WorkZen ends
  // sessions itself when the connection is revoked a moment later. Dynamic import: that service imports this one.
  try {
    const { endLiveScreensForOrganization } = await import('./workzen-live.service');
    await endLiveScreensForOrganization(orgId, 'WORKZEN_DISCONNECTED');
  } catch {
    console.warn('[WorkZen] live screens could not be wound down before disconnecting');
  }

  if (row.encryptedCredentials) {
    let credentials = readCredentials(row);

    const subscription = await WorkzenWebhookSubscription.findOne({ where: { connectionId: row.id } });
    if (subscription) {
      try {
        try {
          await adapter.deleteWebhookSubscription(credentials.accessToken, subscription.workzenSubscriptionId);
        } catch (err) {
          const expired = err instanceof WorkzenApiError
            && (err.kind === 'ACCESS_TOKEN_EXPIRED' || err.kind === 'ACCESS_TOKEN_REJECTED');
          if (!expired || row.status !== WorkzenConnectionStatus.CONNECTED) throw err;
          await refreshNow(orgId, credentials.accessToken);
          await row.reload();
          credentials = readCredentials(row);
          await adapter.deleteWebhookSubscription(credentials.accessToken, subscription.workzenSubscriptionId);
        }
      } catch (err) {
        // Not fatal: deliveries are refused once the connection is no longer CONNECTED.
        console.warn(`[WorkZen] webhook subscription not removed remotely (${err instanceof WorkzenApiError ? err.kind : err instanceof WorkzenFlowError ? err.reason : 'error'})`);
        await row.reload();
      }
    }
  }

  // A refresh above may have found the credentials dead and removed them. Nothing is left to revoke.
  if (row.encryptedCredentials) {
    const credentials = readCredentials(row);
    try {
      if (credentials.refreshToken) await adapter.revokeRemote(credentials.refreshToken, 'refresh_token');
      else await adapter.revokeRemote(credentials.accessToken, 'access_token');
    } catch (err) {
      const alreadyDead = err instanceof WorkzenApiError
        && (err.kind === 'INVALID_GRANT' || err.kind === 'REFRESH_TOKEN_REUSED' || err.kind === 'CONNECTION_REVOKED');
      if (!alreadyDead) {
        await row.update({ status: WorkzenConnectionStatus.REVOCATION_PENDING, lastErrorCode: 'REVOCATION_FAILED' });
        throw new WorkzenFlowError('revocation_failed', err instanceof WorkzenApiError ? err.requestId : null);
      }
    }
  }

  await WorkzenWebhookSubscription.destroy({ where: { connectionId: row.id } });
  await row.update({
    status: WorkzenConnectionStatus.DISCONNECTED,
    encryptedCredentials: null,
    accessTokenExpiresAt: null,
    syncStatus: null,
    lastErrorCode: null,
    disconnectedAt: new Date(),
  });
}

/** The connection's active webhook secrets, for signature verification. Null when none exists. */
export async function webhookSecretsFor(connectionId: string): Promise<{
  currentSecret: string;
  previousSecret: string | null;
  subscription: WorkzenWebhookSubscription;
} | null> {
  const subscription = await WorkzenWebhookSubscription.findOne({ where: { connectionId } });
  if (!subscription) return null;
  const previousValid = subscription.previousSecretExpiresAt !== null
    && subscription.previousSecretExpiresAt.getTime() > Date.now();
  return {
    currentSecret: decryptWorkzenSecret(subscription.encryptedSecret),
    previousSecret: previousValid && subscription.previousEncryptedSecret
      ? decryptWorkzenSecret(subscription.previousEncryptedSecret)
      : null,
    subscription,
  };
}
