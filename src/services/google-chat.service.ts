import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { Op } from 'sequelize';
import { encrypt, decrypt } from '../utils/crypto';
import { generateState } from '../utils/oauth-state';
import { UserGoogleChatCredential } from '../models/user-google-chat-credential.model';
import { OrganizationChatSpace } from '../models/organization-chat-space.model';
import { OrganizationSetting } from '../models/organization.model';
import { extractGaxiosDetails, logGoogleApiError } from './google-drive.service';
import type { ChatMention } from './google-chat-mentions';

const SCOPES = [
  'https://www.googleapis.com/auth/chat.spaces',
  'https://www.googleapis.com/auth/chat.messages',
  'https://www.googleapis.com/auth/chat.memberships',
  'openid',
  'email',
];

/** The Chat permissions every action needs; the rest of SCOPES only identify the person. */
export const REQUIRED_CHAT_SCOPES = SCOPES.filter((s) => s.includes('/auth/chat.'));

/**
 * The Chat permissions a connection lacks. Google's consent screen lets people untick boxes,
 * and a connection without these looks connected but every Chat action is refused.
 */
export function missingChatScopes(scopes: string[] | string | null | undefined): string[] {
  const granted = new Set(Array.isArray(scopes) ? scopes : (scopes ?? '').split(' ').filter(Boolean));
  return REQUIRED_CHAT_SCOPES.filter((s) => !granted.has(s));
}

const TOKEN_SAFETY_BUFFER_MS = 5 * 60 * 1000;

function getOAuth2Client(): OAuth2Client {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_CHAT_REDIRECT_URI || process.env.GOOGLE_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error('Google OAuth configuration is incomplete. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_CHAT_REDIRECT_URI.');
  }

  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

export function isGoogleConfigured(): boolean {
  return !!(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    (process.env.GOOGLE_CHAT_REDIRECT_URI || process.env.GOOGLE_REDIRECT_URI)
  );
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
  idToken: string | null;
}

export async function exchangeCode(code: string): Promise<TokenExchangeResult> {
  const oauth2Client = getOAuth2Client();
  let tokens;
  try {
    const result = await oauth2Client.getToken(code);
    tokens = result.tokens;
  } catch (err) {
    logGoogleApiError('[GoogleChat] token_exchange', err);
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
    idToken: (tokens as Record<string, unknown>).id_token as string ?? null,
  };
}

async function refreshAccessToken(
  orgId: string,
  userId: number,
  credential: UserGoogleChatCredential,
): Promise<string> {
  if (!credential.encryptedRefreshToken) {
    throw new Error('No refresh token available for this credential');
  }

  const refreshToken = decrypt(credential.encryptedRefreshToken);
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
      await credential.update({
        status: 'ERROR',
        encryptedAccessToken: null,
        encryptedRefreshToken: null,
        tokenExpiresAt: null,
      });
      throw new Error('Google Chat refresh token is invalid or revoked. Please reconnect.');
    }

    throw new Error('Failed to refresh Google Chat access token');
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

  await credential.update(updateData);

  return credentials.access_token;
}

export async function getValidAccessToken(orgId: string, userId: number): Promise<string> {
  const credential = await UserGoogleChatCredential.findOne({
    where: { organizationId: orgId, userId },
  });

  if (!credential) {
    throw new Error('No Google Chat credential found for this user. Please connect Google Chat first.');
  }

  if (credential.status === 'DISCONNECTED') {
    throw new Error('Your Google Chat connection is disconnected. Please reconnect.');
  }

  if (credential.status === 'ERROR') {
    throw new Error('Your Google Chat connection has an error. Please reconnect.');
  }

  if (!credential.encryptedAccessToken) {
    throw new Error('No access token available for this credential');
  }

  if (!credential.encryptedRefreshToken) {
    throw new Error('No refresh token available for this credential');
  }

  if (credential.tokenExpiresAt) {
    const now = Date.now();
    const expiry = credential.tokenExpiresAt.getTime();
    if (now < expiry - TOKEN_SAFETY_BUFFER_MS) {
      return decrypt(credential.encryptedAccessToken);
    }
  }

  return refreshAccessToken(orgId, userId, credential);
}

export async function getAuthenticatedChatClient(orgId: string, userId: number) {
  const accessToken = await getValidAccessToken(orgId, userId);
  const oauth2Client = getOAuth2Client();
  oauth2Client.setCredentials({ access_token: accessToken });
  return google.chat({ version: 'v1', auth: oauth2Client });
}

export async function persistCredential(
  orgId: string,
  userId: number,
  tokens: TokenExchangeResult,
): Promise<UserGoogleChatCredential> {
  const encryptedAccess = encrypt(tokens.accessToken);
  const encryptedRefresh = tokens.refreshToken ? encrypt(tokens.refreshToken) : null;

  const [credential] = await UserGoogleChatCredential.findOrCreate({
    where: { organizationId: orgId, userId },
    defaults: {
      organizationId: orgId,
      userId,
      status: 'CONNECTED',
      encryptedAccessToken: encryptedAccess,
      encryptedRefreshToken: encryptedRefresh,
      tokenExpiresAt: tokens.expiresAt,
      scopes: tokens.scopes.join(' '),
    },
  });

  if (credential.status !== 'CONNECTED') {
    const updateData: Record<string, unknown> = {
      status: 'CONNECTED',
      encryptedAccessToken: encryptedAccess,
      tokenExpiresAt: tokens.expiresAt,
      scopes: tokens.scopes.join(' '),
    };

    if (tokens.refreshToken) {
      updateData.encryptedRefreshToken = encryptedRefresh;
    }

    await credential.update(updateData);
  } else {
    const updateData: Record<string, unknown> = {
      encryptedAccessToken: encryptedAccess,
      tokenExpiresAt: tokens.expiresAt,
      scopes: tokens.scopes.join(' '),
    };

    if (tokens.refreshToken) {
      updateData.encryptedRefreshToken = encryptedRefresh;
    }

    await credential.update(updateData);
  }

  return credential;
}

export async function checkCredential(orgId: string, userId: number): Promise<void> {
  const credential = await getUserCredential(orgId, userId);
  if (!credential || credential.status !== 'CONNECTED' || !credential.encryptedRefreshToken) {
    return;
  }
  try {
    await refreshAccessToken(orgId, userId, credential);
  } catch {
    // Google rejected it: refreshAccessToken has already recorded that the connection needs attention.
  }
}

export async function getUserCredential(orgId: string, userId: number): Promise<UserGoogleChatCredential | null> {
  return UserGoogleChatCredential.findOne({
    where: { organizationId: orgId, userId },
  });
}

export async function disconnectCredential(orgId: string, userId: number): Promise<void> {
  const credential = await UserGoogleChatCredential.findOne({
    where: { organizationId: orgId, userId },
  });

  if (!credential) {
    throw new Error('No Google Chat credential found for this user');
  }

  // The token is not revoked at Google: revoking one token cancels the account's whole grant
  // for this app, which would also break Drive and Calendar connected with the same account.
  await credential.update({
    status: 'DISCONNECTED',
    encryptedAccessToken: null,
    encryptedRefreshToken: null,
    tokenExpiresAt: null,
  });
}

export interface ChatSpaceInfo {
  spaceId: string;
  displayName: string | null;
  spaceType: string | null;
  organizationId: string;
}

const spaceInitPromises = new Map<string, Promise<ChatSpaceInfo>>();

export async function ensureOrganizationSpace(orgId: string, userId: number): Promise<ChatSpaceInfo> {
  const existing = await OrganizationChatSpace.findOne({
    where: { organizationId: orgId },
  });

  if (existing) {
    return {
      spaceId: existing.spaceId,
      displayName: existing.displayName,
      spaceType: existing.spaceType,
      organizationId: existing.organizationId,
    };
  }

  const pending = spaceInitPromises.get(orgId);
  if (pending) {
    return pending;
  }

  const promise = doEnsureOrganizationSpace(orgId, userId);
  spaceInitPromises.set(orgId, promise);

  try {
    return await promise;
  } finally {
    spaceInitPromises.delete(orgId);
  }
}

async function doEnsureOrganizationSpace(orgId: string, userId: number): Promise<ChatSpaceInfo> {
  const org = await OrganizationSetting.findByPk(orgId);
  if (!org) {
    throw new Error('Organization not found');
  }

  const chat = await getAuthenticatedChatClient(orgId, userId);

  let spaceResponse;
  try {
    spaceResponse = await chat.spaces.create({
      requestBody: {
        displayName: org.companyName,
        spaceType: 'SPACE',
      },
    });
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 409) {
      const existing = await OrganizationChatSpace.findOne({
        where: { organizationId: orgId },
      });
      if (existing) {
        return {
          spaceId: existing.spaceId,
          displayName: existing.displayName,
          spaceType: existing.spaceType,
          organizationId: existing.organizationId,
        };
      }
    }

    logGoogleApiError('[GoogleChat] space_create', err);
    const googleMsg =
      (details.googleErrorBody as Record<string, unknown>)?.error &&
      typeof (details.googleErrorBody as Record<string, unknown>).error === 'object'
        ? ((details.googleErrorBody as Record<string, Record<string, unknown>>).error.message ?? details.message)
        : details.message;
    throw new Error(String(googleMsg || 'Failed to create Google Chat space'));
  }

  const space = spaceResponse.data;
  if (!space.name) {
    throw new Error('Google Chat did not return a space name');
  }

  const spaceId = space.name.replace('spaces/', '');

  const [chatSpace] = await OrganizationChatSpace.findOrCreate({
    where: { organizationId: orgId },
    defaults: {
      organizationId: orgId,
      provider: 'GOOGLE_CHAT',
      spaceId,
      displayName: space.displayName ?? org.companyName,
      spaceType: space.spaceType ?? 'SPACE',
      spaceState: 'ACTIVE',
    },
  });

  return {
    spaceId: chatSpace.spaceId,
    displayName: chatSpace.displayName,
    spaceType: chatSpace.spaceType,
    organizationId: chatSpace.organizationId,
  };
}

export async function resolveOrganizationSpace(orgId: string): Promise<ChatSpaceInfo | null> {
  const chatSpace = await OrganizationChatSpace.findOne({
    where: { organizationId: orgId },
  });

  if (!chatSpace) {
    return null;
  }

  return {
    spaceId: chatSpace.spaceId,
    displayName: chatSpace.displayName,
    spaceType: chatSpace.spaceType,
    organizationId: chatSpace.organizationId,
  };
}

/** A file on a Google Chat message: uploaded to Chat (resourceName) or shared from Drive (driveFileId). */
export interface ChatAttachment {
  name: string;
  contentName: string;
  contentType: string;
  resourceName?: string;
  driveFileId?: string;
}

export interface ChatMessage {
  name: string;
  sender: {
    name: string;
    displayName: string;
  };
  text: string;
  createTime: string;
  lastUpdateTime?: string;
  thread?: {
    name: string;
  };
  attachments?: ChatAttachment[];
  mentions?: ChatMention[];
}

export async function listMessages(
  orgId: string,
  userId: number,
  pageSize?: number,
  pageToken?: string,
): Promise<{ messages: ChatMessage[]; nextPageToken?: string }> {
  const chatSpace = await OrganizationChatSpace.findOne({
    where: { organizationId: orgId },
  });

  if (!chatSpace) {
    throw new Error('Organization has not initialized Google Chat. Please initialize messaging first.');
  }

  const chat = await getAuthenticatedChatClient(orgId, userId);

  try {
    const response = await chat.spaces.messages.list({
      parent: `spaces/${chatSpace.spaceId}`,
      pageSize: pageSize ?? 50,
      pageToken,
    });

    const messages: ChatMessage[] = (response.data.messages ?? []).map((msg) => ({
      name: msg.name ?? '',
      sender: {
        name: msg.sender?.name ?? '',
        displayName: msg.sender?.displayName ?? '',
      },
      text: msg.text ?? '',
      createTime: msg.createTime ?? '',
      lastUpdateTime: msg.lastUpdateTime ?? undefined,
      thread: msg.thread ? { name: msg.thread.name ?? '' } : undefined,
    }));

    return {
      messages,
      nextPageToken: response.data.nextPageToken ?? undefined,
    };
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 404) {
      throw new Error('Google Chat space not found. It may have been deleted.');
    }
    if (httpStatus === 403) {
      throw new Error('You do not have permission to read messages in this space.');
    }

    logGoogleApiError('[GoogleChat] messages_list', err);
    throw new Error('Failed to list Google Chat messages');
  }
}

export async function sendMessage(
  orgId: string,
  userId: number,
  text: string,
): Promise<ChatMessage> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Message text cannot be empty');
  }

  if (trimmed.length > 40000) {
    throw new Error('Message exceeds maximum length of 40,000 characters');
  }

  const chatSpace = await OrganizationChatSpace.findOne({
    where: { organizationId: orgId },
  });

  if (!chatSpace) {
    throw new Error('Organization has not initialized Google Chat. Please initialize messaging first.');
  }

  const chat = await getAuthenticatedChatClient(orgId, userId);

  try {
    const response = await chat.spaces.messages.create({
      parent: `spaces/${chatSpace.spaceId}`,
      requestBody: {
        text: trimmed,
      },
    });

    const msg = response.data;
    return {
      name: msg.name ?? '',
      sender: {
        name: msg.sender?.name ?? '',
        displayName: msg.sender?.displayName ?? '',
      },
      text: msg.text ?? '',
      createTime: msg.createTime ?? '',
      lastUpdateTime: msg.lastUpdateTime ?? undefined,
      thread: msg.thread ? { name: msg.thread.name ?? '' } : undefined,
    };
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 404) {
      throw new Error('Google Chat space not found. It may have been deleted.');
    }
    if (httpStatus === 403) {
      throw new Error('You do not have permission to send messages in this space.');
    }
    if (httpStatus === 400) {
      throw new Error('Invalid message. Please check the message content.');
    }

    logGoogleApiError('[GoogleChat] messages_create', err);
    throw new Error('Failed to send Google Chat message');
  }
}

export interface ChatMembership {
  name: string;
  memberName: string;
  displayName: string;
  role: string;
  state: string;
  memberType?: string;
}

export async function ensureMembership(
  orgId: string,
  userId: number,
  email: string,
): Promise<ChatMembership> {
  const chatSpace = await OrganizationChatSpace.findOne({
    where: { organizationId: orgId },
  });

  if (!chatSpace) {
    throw new Error('Organization has not initialized Google Chat. Please initialize messaging first.');
  }

  const chat = await getAuthenticatedChatClient(orgId, userId);

  try {
    const response = await chat.spaces.members.create({
      parent: `spaces/${chatSpace.spaceId}`,
      requestBody: {
        member: {
          name: `users/${email}`,
          type: 'HUMAN',
        },
        role: 'ROLE_MEMBER',
      },
    });

    const member = response.data;
    return {
      name: member.name ?? '',
      memberName: member.member?.name ?? `users/${email}`,
      displayName: member.member?.displayName ?? email,
      role: member.role ?? 'ROLE_MEMBER',
      state: member.state ?? 'JOINED',
    };
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 409) {
      return {
        name: `spaces/${chatSpace.spaceId}/members/${encodeURIComponent(email)}`,
        memberName: `users/${email}`,
        displayName: email,
        role: 'ROLE_MEMBER',
        state: 'JOINED',
      };
    }
    if (httpStatus === 403) {
      throw new Error('You do not have permission to add members to this space.');
    }
    if (httpStatus === 400) {
      throw new Error(`Invalid member: ${email}`);
    }

    logGoogleApiError('[GoogleChat] members_create', err);
    throw new Error('Failed to add member to Google Chat space');
  }
}

export async function listMembers(
  orgId: string,
  userId: number,
  spaceId?: string,
): Promise<ChatMembership[]> {
  if (spaceId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(spaceId)) throw new Error('Invalid conversation');
  const chatSpace = spaceId ? { spaceId } : await OrganizationChatSpace.findOne({
    where: { organizationId: orgId },
  });

  if (!chatSpace) {
    throw new Error('Organization has not initialized Google Chat. Please initialize messaging first.');
  }

  const chat = await getAuthenticatedChatClient(orgId, userId);

  try {
    const members: ChatMembership[] = [];
    let pageToken: string | undefined;
    do {
      const response = await chat.spaces.members.list({
        parent: `spaces/${chatSpace.spaceId}`,
        pageSize: 1000,
        pageToken,
      });
      members.push(...(response.data.memberships ?? []).map((m) => ({
        name: m.name ?? '',
        memberName: m.member?.name ?? '',
        displayName: m.member?.displayName ?? '',
        role: m.role ?? '',
        state: m.state ?? '',
        memberType: m.member?.type ?? '',
      })));
      pageToken = response.data.nextPageToken ?? undefined;
    } while (pageToken);
    return members;
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 403) {
      throw new Error('You do not have permission to list members in this space.');
    }

    logGoogleApiError('[GoogleChat] members_list', err);
    throw new Error('Failed to list Google Chat space members');
  }
}

async function findExistingMemberUserId(
  orgId: string,
  excludeUserId: number,
): Promise<number | null> {
  const credential = await UserGoogleChatCredential.findOne({
    where: {
      organizationId: orgId,
      status: 'CONNECTED',
      userId: { [Op.ne]: excludeUserId },
    },
  });

  return credential ? credential.userId : null;
}

export type AutoJoinResult =
  | { status: 'no_space' }
  | { status: 'no_member_available'; reason: string }
  | { status: 'joined' };

export async function autoJoinOrganizationSpace(
  orgId: string,
  userId: number,
  email: string,
): Promise<AutoJoinResult> {
  const chatSpace = await OrganizationChatSpace.findOne({
    where: { organizationId: orgId },
  });

  if (!chatSpace) {
    return { status: 'no_space' };
  }

  const existingMemberUserId = await findExistingMemberUserId(orgId, userId);

  if (!existingMemberUserId) {
    const details = {
      orgId,
      userId,
      email,
      spaceId: chatSpace.spaceId,
      reason: 'Organization Google Chat space exists, but no connected organization member is available to add this user',
    };
    console.error(
      `[GoogleChat] auto_join skipped: ${JSON.stringify(details)}`,
    );
    return { status: 'no_member_available', reason: details.reason };
  }

  try {
    await ensureMembership(orgId, existingMemberUserId, email);
    return { status: 'joined' };
  } catch (err) {
    const details = extractGaxiosDetails(err);
    logGoogleApiError('[GoogleChat] auto_join membership_create failed', err);
    console.error(
      `[GoogleChat] auto_join context: ${JSON.stringify({
        orgId,
        userId,
        email,
        existingMemberUserId,
        spaceId: chatSpace.spaceId,
      })}`,
    );
    throw err;
  }
}
