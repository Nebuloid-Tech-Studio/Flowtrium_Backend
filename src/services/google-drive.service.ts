import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { encrypt, decrypt } from '../utils/crypto';
import { generateState } from '../utils/oauth-state';
import { OrganizationIntegration } from '../models/organization-integration.model';
import { IntegrationProvider, IntegrationStatus, DriveType } from '../types';
import { invalidateOrganizationProvider } from './storage.service';

const SCOPES = ['https://www.googleapis.com/auth/drive.file'];
const FLOWTRIUM_FOLDER_NAME = 'Flowtrium';
const TOKEN_SAFETY_BUFFER_MS = 5 * 60 * 1000;

/**
 * The Drive permissions a connection lacks. Google's consent screen lets people untick boxes;
 * a connection without them looks connected while every action is refused.
 */
export function missingScopes(scopes: string[] | string | null | undefined): string[] {
  const granted = new Set(Array.isArray(scopes) ? scopes : (scopes ?? '').split(' ').filter(Boolean));
  return SCOPES.filter((s) => !granted.has(s));
}

export function extractGaxiosDetails(err: unknown): Record<string, unknown> {
  if (!err || typeof err !== 'object') return {};
  const e = err as Record<string, unknown>;
  const details: Record<string, unknown> = {
    name: e.name,
    message: e.message,
  };
  if (typeof e.status === 'number') details.httpStatus = e.status;
  if (typeof e.statusText === 'string') details.httpStatusText = e.statusText;
  if (e.errors && Array.isArray(e.errors)) {
    details.googleErrors = (e.errors as Array<Record<string, unknown>>).map((ge) => ({
      message: ge.message,
      reason: ge.reason,
      domain: ge.domain,
    }));
  }
  if (e.response && typeof e.response === 'object') {
    const resp = e.response as Record<string, unknown>;
    if (typeof resp.status === 'number') details.responseStatus = resp.status;
    if (resp.data && typeof resp.data === 'object') {
      const data = resp.data as Record<string, unknown>;
      if (data.error) details.googleErrorBody = data.error;
    }
  }
  return details;
}

export function logGoogleApiError(operation: string, err: unknown): void {
  const details = extractGaxiosDetails(err);
  console.error(`[GoogleDrive] ${operation} failed:`, JSON.stringify(details, null, 2));
}

function getOAuth2Client(): OAuth2Client {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error('Google OAuth configuration is incomplete. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI.');
  }

  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

export function getAuthorizationUrl(userId: number, orgId: string): string {
  const oauth2Client = getOAuth2Client();
  const state = generateState(userId, orgId);

  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    state,
    prompt: 'consent',
  });
}

export interface TokenExchangeResult {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
  scopes: string[];
}

export async function exchangeCode(code: string): Promise<TokenExchangeResult> {
  const oauth2Client = getOAuth2Client();
  let tokens;
  try {
    const result = await oauth2Client.getToken(code);
    tokens = result.tokens;
  } catch (err) {
    logGoogleApiError('token_exchange', err);
    throw err;
  }

  if (!tokens.access_token) {
    throw new Error('Google did not return an access token');
  }

  const expiresAt = new Date();
  if (tokens.expiry_date) {
    expiresAt.setTime(tokens.expiry_date);
  } else {
    expiresAt.setHours(expiresAt.getHours() + 1);
  }

  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? null,
    expiresAt,
    scopes: tokens.scope?.split(' ') ?? SCOPES,
  };
}

export interface DriveUserInfo {
  email: string;
  displayName: string;
  photoLink: string | null;
  driveId: string | null;
  driveType: DriveType;
}

export async function getDriveUserInfoFromToken(accessToken: string): Promise<DriveUserInfo> {
  const oauth2Client = getOAuth2Client();
  oauth2Client.setCredentials({ access_token: accessToken });
  return fetchDriveUserInfo(oauth2Client);
}

export async function getDriveUserInfo(orgId: string): Promise<DriveUserInfo> {
  const accessToken = await getValidAccessToken(orgId);
  const oauth2Client = getOAuth2Client();
  oauth2Client.setCredentials({ access_token: accessToken });
  return fetchDriveUserInfo(oauth2Client);
}

async function fetchDriveUserInfo(oauth2Client: OAuth2Client): Promise<DriveUserInfo> {

  const drive = google.drive({ version: 'v3', auth: oauth2Client });
  let aboutResponse;
  try {
    aboutResponse = await drive.about.get({
      fields: 'user',
    });
  } catch (err) {
    logGoogleApiError('drive_user_info', err);
    throw err;
  }

  const user = aboutResponse.data.user;

  if (!user) {
    throw new Error('Google did not return user information');
  }

  return {
    email: user.emailAddress ?? '',
    displayName: user.displayName ?? '',
    photoLink: user.photoLink ?? null,
    driveId: null,
    driveType: DriveType.MY_DRIVE,
  };
}

async function refreshAccessToken(
  orgId: string,
  integration: OrganizationIntegration,
): Promise<string> {
  if (!integration.encryptedRefreshToken) {
    throw new Error('No refresh token available for this integration');
  }

  const refreshToken = decrypt(integration.encryptedRefreshToken);
  const oauth2Client = getOAuth2Client();
  oauth2Client.setCredentials({ refresh_token: refreshToken });

  let credentials;
  try {
    const result = await oauth2Client.refreshAccessToken();
    credentials = result.credentials;
  } catch (err) {
    const isInvalidGrant =
      err instanceof Error &&
      (err.message.includes('invalid_grant') ||
        err.message.includes('Token has been expired or revoked'));

    if (isInvalidGrant) {
      await integration.update({
        status: IntegrationStatus.ERROR,
        lastError: 'Google refresh token is invalid or revoked. Please reconnect.',
        encryptedAccessToken: null,
        encryptedRefreshToken: null,
        tokenExpiresAt: null,
      });
      throw new Error('Google refresh token is invalid or revoked. Please reconnect.');
    }

    throw new Error('Failed to refresh Google access token');
  }

  if (!credentials.access_token) {
    throw new Error('Failed to refresh access token');
  }

  const newEncryptedAccess = encrypt(credentials.access_token);
  const newExpiresAt = new Date();
  if (credentials.expiry_date) {
    newExpiresAt.setTime(credentials.expiry_date);
  } else {
    newExpiresAt.setHours(newExpiresAt.getHours() + 1);
  }

  const updateData: Record<string, unknown> = {
    encryptedAccessToken: newEncryptedAccess,
    tokenExpiresAt: newExpiresAt,
  };

  if (credentials.refresh_token) {
    updateData.encryptedRefreshToken = encrypt(credentials.refresh_token);
  }

  await integration.update(updateData);

  return credentials.access_token;
}

export async function getValidAccessToken(orgId: string): Promise<string> {
  const integration = await OrganizationIntegration.findOne({
    where: { organizationId: orgId, provider: IntegrationProvider.GOOGLE_DRIVE },
  });

  if (!integration) {
    throw new Error('No Google Drive integration found for this organization');
  }

  if (integration.status === IntegrationStatus.DISCONNECTED) {
    throw new Error('Google Drive integration is disconnected. Please reconnect.');
  }

  if (integration.status === IntegrationStatus.ERROR) {
    throw new Error('Google Drive integration has an error. Please reconnect.');
  }

  if (!integration.encryptedAccessToken) {
    throw new Error('No access token available for this integration');
  }

  if (!integration.encryptedRefreshToken) {
    throw new Error('No refresh token available for this integration');
  }

  if (integration.tokenExpiresAt) {
    const now = Date.now();
    const expiry = integration.tokenExpiresAt.getTime();
    if (now < expiry - TOKEN_SAFETY_BUFFER_MS) {
      return decrypt(integration.encryptedAccessToken);
    }
  }

  return refreshAccessToken(orgId, integration);
}

/**
 * Asks Google whether the organization's Drive connection still works. A connection Google has
 * revoked is marked as needing attention (refreshAccessToken does that), instead of looking fine
 * until the next upload fails.
 */
export async function checkConnection(orgId: string): Promise<void> {
  const integration = await getIntegration(orgId);
  if (!integration || integration.status !== IntegrationStatus.CONNECTED || !integration.encryptedRefreshToken) {
    return;
  }
  try {
    await refreshAccessToken(orgId, integration);
  } catch {
    // Already recorded on the integration when Google rejected it; nothing more to do here.
  }
}

export async function getAuthenticatedDriveClient(orgId: string) {
  const accessToken = await getValidAccessToken(orgId);
  const oauth2Client = getOAuth2Client();
  oauth2Client.setCredentials({ access_token: accessToken });
  return google.drive({ version: 'v3', auth: oauth2Client });
}

const rootFolderInitPromises = new Map<string, Promise<string>>();

export async function ensureFlowtriumRootFolder(orgId: string): Promise<string> {
  const integration = await OrganizationIntegration.findOne({
    where: { organizationId: orgId, provider: IntegrationProvider.GOOGLE_DRIVE },
  });

  if (!integration) {
    throw new Error('No Google Drive integration found for this organization');
  }

  if (integration.rootFolderId) {
    try {
      const drive = await getAuthenticatedDriveClient(orgId);
      await drive.files.get({ fileId: integration.rootFolderId, fields: 'id' });
      return integration.rootFolderId;
    } catch {
      await integration.update({ rootFolderId: null });
    }
  }

  const existing = rootFolderInitPromises.get(orgId);
  if (existing) {
    return existing;
  }

  const promise = doEnsureRootFolder(orgId, integration);
  rootFolderInitPromises.set(orgId, promise);

  try {
    return await promise;
  } finally {
    rootFolderInitPromises.delete(orgId);
  }
}

async function doEnsureRootFolder(
  orgId: string,
  integration: OrganizationIntegration,
): Promise<string> {
  const drive = await getAuthenticatedDriveClient(orgId);

  let searchResponse;
  try {
    searchResponse = await drive.files.list({
      q: `name = '${FLOWTRIUM_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
      fields: 'files(id, name)',
      spaces: 'drive',
    });
  } catch (err) {
    logGoogleApiError('root_folder_list', err);
    throw err;
  }

  if (searchResponse.data.files && searchResponse.data.files.length > 0) {
    const folderId = searchResponse.data.files[0].id!;
    await integration.update({ rootFolderId: folderId });
    return folderId;
  }

  let createResponse;
  try {
    createResponse = await drive.files.create({
      requestBody: {
        name: FLOWTRIUM_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      },
      fields: 'id',
    });
  } catch (err) {
    logGoogleApiError('root_folder_create', err);
    throw err;
  }

  const folderId = createResponse.data.id!;
  await integration.update({ rootFolderId: folderId });
  return folderId;
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

const folderResolvePromises = new Map<string, Promise<string>>();

async function resolveOrCreateFolder(
  drive: ReturnType<typeof google.drive>,
  parentId: string,
  folderName: string,
): Promise<string> {
  const cacheKey = `${parentId}:${folderName}`;
  const cached = folderResolvePromises.get(cacheKey);
  if (cached) return cached;

  const promise = doResolveOrCreateFolder(drive, parentId, folderName, cacheKey);
  folderResolvePromises.set(cacheKey, promise);

  try {
    return await promise;
  } finally {
    folderResolvePromises.delete(cacheKey);
  }
}

async function doResolveOrCreateFolder(
  drive: ReturnType<typeof google.drive>,
  parentId: string,
  folderName: string,
  cacheKey: string,
): Promise<string> {
  const escapedName = escapeDriveQuery(folderName);
  const q = `name = '${escapedName}' and mimeType = '${FOLDER_MIME_TYPE}' and '${parentId}' in parents and trashed = false`;

  let searchResponse;
  try {
    searchResponse = await drive.files.list({
      q,
      fields: 'files(id)',
      spaces: 'drive',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
  } catch (err) {
    logGoogleApiError('folder_resolve', err);
    throw err;
  }

  if (searchResponse.data.files && searchResponse.data.files.length > 0) {
    return searchResponse.data.files[0].id!;
  }

  let createResponse;
  try {
    createResponse = await drive.files.create({
      requestBody: {
        name: folderName,
        mimeType: FOLDER_MIME_TYPE,
        parents: [parentId],
      },
      fields: 'id',
      supportsAllDrives: true,
    });
  } catch (err) {
    if (err && typeof err === 'object') {
      const e = err as Record<string, unknown>;
      if (typeof e.status === 'number' && e.status === 404) {
        return doResolveOrCreateFolder(drive, parentId, folderName, cacheKey);
      }
    }
    logGoogleApiError('folder_create', err);
    throw err;
  }

  return createResponse.data.id!;
}

export async function resolveOrganizationFolder(
  orgId: string,
  orgName: string,
): Promise<string> {
  const rootFolderId = await ensureFlowtriumRootFolder(orgId);
  const drive = await getAuthenticatedDriveClient(orgId);
  return resolveOrCreateFolder(drive, rootFolderId, orgName);
}

export async function resolveProjectFolder(
  orgId: string,
  orgFolderId: string,
  projectName: string,
): Promise<string> {
  const drive = await getAuthenticatedDriveClient(orgId);
  return resolveOrCreateFolder(drive, orgFolderId, projectName);
}

export async function resolveTaskFolder(
  orgId: string,
  projectFolderId: string,
  taskTitle: string,
): Promise<string> {
  const drive = await getAuthenticatedDriveClient(orgId);
  return resolveOrCreateFolder(drive, projectFolderId, taskTitle);
}

export async function resolveTaskUploadFolder(
  orgId: string,
  taskTitle: string,
  projectName: string,
  orgName: string,
): Promise<string> {
  const rootFolderId = await ensureFlowtriumRootFolder(orgId);
  const orgFolderId = await resolveOrganizationFolder(orgId, orgName);
  const projectFolderId = await resolveProjectFolder(orgId, orgFolderId, projectName);
  return resolveTaskFolder(orgId, projectFolderId, taskTitle);
}

export async function persistIntegration(
  orgId: string,
  userId: number,
  tokens: TokenExchangeResult,
  driveInfo: DriveUserInfo,
): Promise<OrganizationIntegration> {
  const encryptedAccess = encrypt(tokens.accessToken);
  const encryptedRefresh = tokens.refreshToken ? encrypt(tokens.refreshToken) : null;

  const [integration] = await OrganizationIntegration.findOrCreate({
    where: { organizationId: orgId, provider: IntegrationProvider.GOOGLE_DRIVE },
    defaults: {
      organizationId: orgId,
      provider: IntegrationProvider.GOOGLE_DRIVE,
      status: IntegrationStatus.CONNECTED,
      connectedByUserId: userId,
      displayName: driveInfo.displayName,
      encryptedAccessToken: encryptedAccess,
      encryptedRefreshToken: encryptedRefresh,
      tokenExpiresAt: tokens.expiresAt,
      scopes: tokens.scopes.join(' '),
      driveType: driveInfo.driveType,
      driveId: driveInfo.driveId,
    },
  });

  if (integration.status !== IntegrationStatus.CONNECTED) {
    const updateData: Record<string, unknown> = {
      status: IntegrationStatus.CONNECTED,
      connectedByUserId: userId,
      displayName: driveInfo.displayName,
      encryptedAccessToken: encryptedAccess,
      tokenExpiresAt: tokens.expiresAt,
      scopes: tokens.scopes.join(' '),
      driveType: driveInfo.driveType,
      driveId: driveInfo.driveId,
      lastError: null,
    };

    if (tokens.refreshToken) {
      updateData.encryptedRefreshToken = encryptedRefresh;
    }

    await integration.update(updateData);
  } else {
    const updateData: Record<string, unknown> = {
      connectedByUserId: userId,
      displayName: driveInfo.displayName,
      encryptedAccessToken: encryptedAccess,
      tokenExpiresAt: tokens.expiresAt,
      scopes: tokens.scopes.join(' '),
      driveType: driveInfo.driveType,
      driveId: driveInfo.driveId,
      lastError: null,
    };

    if (tokens.refreshToken) {
      updateData.encryptedRefreshToken = encryptedRefresh;
    }

    await integration.update(updateData);
  }

  return integration;
}

export async function disconnectIntegration(orgId: string): Promise<void> {
  const integration = await OrganizationIntegration.findOne({
    where: { organizationId: orgId, provider: IntegrationProvider.GOOGLE_DRIVE },
  });

  if (!integration) {
    throw new Error('No Google Drive integration found for this organization');
  }

  // The token is not revoked at Google: revoking one token cancels the account's whole grant
  // for this app, which would also break Chat and Calendar connected with the same account.
  await integration.update({
    status: IntegrationStatus.DISCONNECTED,
    encryptedAccessToken: null,
    encryptedRefreshToken: null,
    tokenExpiresAt: null,
    driveId: null,
    rootFolderId: null,
    lastError: null,
  });

  invalidateOrganizationProvider(orgId);
}

export async function getIntegration(orgId: string): Promise<OrganizationIntegration | null> {
  return OrganizationIntegration.findOne({
    where: { organizationId: orgId, provider: IntegrationProvider.GOOGLE_DRIVE },
  });
}

export function isGoogleConfigured(): boolean {
  return !!(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.GOOGLE_REDIRECT_URI
  );
}
