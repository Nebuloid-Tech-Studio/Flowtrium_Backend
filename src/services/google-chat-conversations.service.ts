import { User } from '../models/user.model';
import { extractGaxiosDetails, logGoogleApiError } from './google-drive.service';
import { ChatAttachment, ChatMessage, getAuthenticatedChatClient, getValidAccessToken, listMembers } from './google-chat.service';
import { mentionText, mentionedMembers } from './google-chat-mentions';
import { Readable } from 'stream';
import { Op } from 'sequelize';
import { google } from 'googleapis';
import { ChatDirectConversation } from '../models/chat-direct-conversation.model';
import { ChatSpace } from '../models/chat-space.model';
import { ChatSpaceInvite } from '../models/chat-space-invite.model';
import { OrganizationChatSpace } from '../models/organization-chat-space.model';

export type ConversationType = 'DIRECT_MESSAGE' | 'GROUP_CHAT' | 'SPACE';

export interface Conversation {
  spaceId: string;
  type: ConversationType;
  displayName: string;
  /** Invited but not yet accepted in Google Chat; it can't be opened here until then. */
  pending?: boolean;
}

export const CHAT_REQUEST_PENDING =
  'You have not accepted this chat yet. Open Google Chat, accept the request from this person, then reply here.';

export const CHAT_PERMISSIONS_MISSING =
  "Google Chat permissions are missing. Disconnect Google Chat, connect it again, and tick every box on Google's permission screen.";

const SPACE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function spaceName(spaceId: string): string {
  if (!SPACE_ID_PATTERN.test(spaceId)) {
    throw new Error('Invalid conversation');
  }
  return `spaces/${spaceId}`;
}

function googleFailure(operation: string, err: unknown, fallback: string): Error {
  const httpStatus = extractGaxiosDetails(err).httpStatus as number | undefined;
  if (httpStatus === 404) return new Error('Conversation not found.');
  if (httpStatus === 403) {
    const body = extractGaxiosDetails(err).googleErrorBody as { details?: Array<{ reason?: string }> } | undefined;
    if (body?.details?.some((d) => d.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')) {
      return new Error(CHAT_PERMISSIONS_MISSING);
    }
    return new Error('You do not have access to this conversation.');
  }
  logGoogleApiError(`[GoogleChat] ${operation}`, err);
  return new Error(fallback);
}

const CACHE_TTL_MS = 10 * 60 * 1000;

type Cache<T> = Map<string, { value: T; expires: number }>;

function cached<T>(store: Cache<T>, key: string): T | undefined {
  const hit = store.get(key);
  return hit && hit.expires > Date.now() ? hit.value : undefined;
}

function remember<T>(store: Cache<T>, key: string, value: T): T {
  store.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
  return value;
}

const selfCache: Cache<string> = new Map();

/** The signed-in person's own Google Chat id (`users/123`), used to tell their messages from others'. */
export async function getSelfMemberName(orgId: string, userId: number): Promise<string | null> {
  const key = `${orgId}:${userId}`;
  const hit = cached(selfCache, key);
  if (hit) return hit;
  try {
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: await getValidAccessToken(orgId, userId) });
    const me = await google.oauth2({ version: 'v2', auth }).userinfo.get();
    return me.data.id ? remember(selfCache, key, `users/${me.data.id}`) : null;
  } catch {
    return null;
  }
}

function orderedPair(a: number, b: number): { userLowId: number; userHighId: number } {
  return { userLowId: Math.min(a, b), userHighId: Math.max(a, b) };
}

/** Personal chats this user has with colleagues, as spaceId -> the colleague's name. */
async function directChatNames(orgId: string, userId: number): Promise<Map<string, string>> {
  const rows = await ChatDirectConversation.findAll({
    where: { organizationId: orgId, [Op.or]: [{ userLowId: userId }, { userHighId: userId }] },
  });
  if (rows.length === 0) return new Map();

  const otherIdOf = (row: ChatDirectConversation) => (row.userLowId === userId ? row.userHighId : row.userLowId);
  const users = await User.findAll({
    where: { id: rows.map(otherIdOf), organizationId: orgId },
    attributes: ['id', 'name'],
  });
  const nameById = new Map(users.map((u) => [u.id, u.name]));

  const names = new Map<string, string>();
  for (const row of rows) {
    const name = nameById.get(otherIdOf(row));
    if (name) names.set(row.spaceId, name);
  }
  return names;
}

async function rememberDirectChat(
  orgId: string,
  userId: number,
  targetUserId: number,
  spaceId: string,
): Promise<void> {
  const pair = orderedPair(userId, targetUserId);
  const [row] = await ChatDirectConversation.findOrCreate({
    where: { organizationId: orgId, ...pair },
    defaults: { organizationId: orgId, ...pair, spaceId },
  });
  if (row.spaceId !== spaceId) {
    await row.update({ spaceId });
  }
}

/** The spaces that belong to this organization: its company-wide space and those made in Flowtrium. */
async function organizationSpaceIds(orgId: string): Promise<Set<string>> {
  const [created, companyWide] = await Promise.all([
    ChatSpace.findAll({ where: { organizationId: orgId }, attributes: ['spaceId'] }),
    OrganizationChatSpace.findAll({ where: { organizationId: orgId }, attributes: ['spaceId'] }),
  ]);
  return new Set([...created, ...companyWide].map((row) => row.spaceId));
}

export async function listConversations(
  orgId: string,
  userId: number,
): Promise<{ conversations: Conversation[]; self: string | null }> {
  const chat = await getAuthenticatedChatClient(orgId, userId);

  let spaces;
  try {
    const res = await chat.spaces.list({
      pageSize: 100,
      filter: 'spaceType = "SPACE" OR spaceType = "GROUP_CHAT" OR spaceType = "DIRECT_MESSAGE"',
    });
    spaces = res.data.spaces ?? [];
  } catch (err) {
    throw googleFailure('spaces_list', err, 'Failed to load conversations');
  }

  const [self, directNames, orgSpaces] = await Promise.all([
    getSelfMemberName(orgId, userId),
    directChatNames(orgId, userId),
    organizationSpaceIds(orgId),
  ]);

  // The person's Google account may hold any number of private conversations. Only the ones
  // that belong to Flowtrium are shown: personal chats with colleagues, and this organization's spaces.
  const conversations: Conversation[] = [];
  for (const space of spaces) {
    const spaceId = (space.name ?? '').replace('spaces/', '');
    const colleague = directNames.get(spaceId);
    if (colleague) {
      conversations.push({ spaceId, type: 'DIRECT_MESSAGE', displayName: colleague });
    } else if (orgSpaces.has(spaceId)) {
      conversations.push({ spaceId, type: 'SPACE', displayName: space.displayName || 'Space' });
    }
  }
  // Spaces this person was added to in Flowtrium but hasn't accepted in Google Chat yet.
  const joined = new Set(conversations.map((c) => c.spaceId));
  const invites = await ChatSpaceInvite.findAll({ where: { organizationId: orgId, userId } });
  for (const invite of invites) {
    if (joined.has(invite.spaceId)) {
      await invite.destroy();
      continue;
    }
    conversations.push({ spaceId: invite.spaceId, type: 'SPACE', displayName: invite.displayName, pending: true });
  }
  conversations.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return { conversations, self };
}

// Only colleagues from the same organization can be messaged or added.
async function colleagueEmails(orgId: string, userIds: number[]): Promise<string[]> {
  const users = await User.findAll({
    where: { id: userIds, organizationId: orgId, status: 'ACTIVE' },
    attributes: ['email'],
  });
  if (users.length !== new Set(userIds).size) {
    throw new Error('One or more people were not found in your organization');
  }
  return users.map((u) => u.email);
}

export async function openDirectMessage(
  orgId: string,
  userId: number,
  targetUserId: number,
): Promise<Conversation> {
  if (targetUserId === userId) {
    throw new Error('You cannot start a chat with yourself');
  }
  const target = await User.findOne({
    where: { id: targetUserId, organizationId: orgId, status: 'ACTIVE' },
    attributes: ['email', 'name'],
  });
  if (!target) {
    throw new Error('This person was not found in your organization');
  }

  const chat = await getAuthenticatedChatClient(orgId, userId);
  const member = `users/${target.email}`;
  let spaceId = '';

  try {
    const existing = await chat.spaces.findDirectMessage({ name: member });
    spaceId = (existing.data.name ?? '').replace('spaces/', '');
  } catch (err) {
    // 404 only means the two have never chatted; anything else is a real failure.
    if (extractGaxiosDetails(err).httpStatus !== 404) {
      throw googleFailure('dm_find', err, 'Failed to open the chat');
    }
  }

  if (!spaceId) {
    try {
      const created = await chat.spaces.setup({
        requestBody: {
          space: { spaceType: 'DIRECT_MESSAGE', singleUserBotDm: false },
          memberships: [{ member: { name: member, type: 'HUMAN' } }],
        },
      });
      spaceId = (created.data.name ?? '').replace('spaces/', '');
    } catch (err) {
      throw googleFailure('dm_setup', err, 'Failed to start the chat');
    }
  }
  if (!spaceId) {
    throw new Error('Failed to start the chat');
  }

  await rememberDirectChat(orgId, userId, targetUserId, spaceId);
  return { spaceId, type: 'DIRECT_MESSAGE', displayName: target.name };
}

export async function createSpace(
  orgId: string,
  userId: number,
  displayName: string,
  memberUserIds: number[],
): Promise<Conversation> {
  const name = displayName.trim();
  if (!name || name.length > 128) {
    throw new Error('Space name must be 1-128 characters');
  }
  const others = [...new Set(memberUserIds)].filter((id) => id !== userId);
  if (others.length > 20) {
    throw new Error('A space can be created with at most 20 people; add more afterwards');
  }
  const emails = others.length ? await colleagueEmails(orgId, others) : [];
  // Re-read so the ids kept for invitations match the emails sent to Google.
  const invitees = others.length
    ? await User.findAll({ where: { id: others, organizationId: orgId, status: 'ACTIVE' }, attributes: ['id'] })
    : [];

  const chat = await getAuthenticatedChatClient(orgId, userId);
  try {
    const created = await chat.spaces.setup({
      requestBody: {
        space: { spaceType: 'SPACE', displayName: name },
        memberships: emails.map((email) => ({
          member: { name: `users/${email}`, type: 'HUMAN' },
        })),
      },
    });
    const spaceId = (created.data.name ?? '').replace('spaces/', '');
    await ChatSpace.findOrCreate({
      where: { organizationId: orgId, spaceId },
      defaults: { organizationId: orgId, spaceId, createdBy: userId },
    });
    if (invitees.length) {
      await ChatSpaceInvite.bulkCreate(
        invitees.map((u) => ({ organizationId: orgId, spaceId, displayName: name, userId: u.id, invitedBy: userId })),
        { ignoreDuplicates: true },
      );
    }
    return { spaceId, type: 'SPACE', displayName: name };
  } catch (err) {
    if (extractGaxiosDetails(err).httpStatus === 409) {
      throw new Error('A space with this name already exists');
    }
    throw googleFailure('space_setup', err, 'Failed to create the space');
  }
}
type RawMessage = {
  name?: string | null;
  sender?: { name?: string | null; displayName?: string | null } | null;
  text?: string | null;
  annotations?: Array<{
    type?: string | null;
    startIndex?: number | null;
    length?: number | null;
    userMention?: { user?: { name?: string | null; displayName?: string | null } | null } | null;
  }> | null;
  createTime?: string | null;
  lastUpdateTime?: string | null;
  thread?: { name?: string | null } | null;
  attachment?: Array<{
    name?: string | null;
    contentName?: string | null;
    contentType?: string | null;
    attachmentDataRef?: { resourceName?: string | null } | null;
    driveDataRef?: { driveFileId?: string | null } | null;
  }> | null;
};

function toAttachments(raw: RawMessage['attachment']): ChatAttachment[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  return raw.map((a) => ({
    name: a.name ?? '',
    contentName: a.contentName ?? 'File',
    contentType: a.contentType ?? 'application/octet-stream',
    resourceName: a.attachmentDataRef?.resourceName ?? undefined,
    driveFileId: a.driveDataRef?.driveFileId ?? undefined,
  }));
}

function toChatMessage(msg: RawMessage): ChatMessage {
  return {
    name: msg.name ?? '',
    sender: { name: msg.sender?.name ?? '', displayName: msg.sender?.displayName ?? '' },
    text: msg.text ?? '',
    mentions: msg.annotations?.filter((a) => a.type === 'USER_MENTION' && a.userMention?.user?.name)
      .map((a) => ({
        startIndex: a.startIndex ?? 0,
        length: a.length ?? 0,
        memberName: a.userMention!.user!.name!,
        displayName: a.userMention!.user!.displayName ?? undefined,
      })),
    createTime: msg.createTime ?? '',
    lastUpdateTime: msg.lastUpdateTime ?? undefined,
    thread: msg.thread ? { name: msg.thread.name ?? '' } : undefined,
    attachments: toAttachments(msg.attachment),
  };
}

export async function listConversationMessages(
  orgId: string,
  userId: number,
  spaceId: string,
  pageToken?: string,
): Promise<{ messages: ChatMessage[]; nextPageToken?: string }> {
  const parent = spaceName(spaceId);
  const chat = await getAuthenticatedChatClient(orgId, userId);
  try {
    // Newest first, so the first page is the latest part of the conversation.
    const res = await chat.spaces.messages.list({
      parent,
      pageSize: 50,
      pageToken,
      orderBy: 'createTime desc',
    });
    return {
      messages: (res.data.messages ?? []).map(toChatMessage).reverse(),
      nextPageToken: res.data.nextPageToken ?? undefined,
    };
  } catch (err) {
    throw googleFailure('conversation_messages_list', err, 'Failed to load messages');
  }
}

export interface ChatFileUpload {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}

/** Google checks the caller's own access; only joined humans with canonical Google IDs are selectable. */
export async function listConversationMembers(orgId: string, userId: number, spaceId: string) {
  spaceName(spaceId);
  return (await listMembers(orgId, userId, spaceId))
    .filter((m) => m.state === 'JOINED' && m.memberType === 'HUMAN' && /^users\/\d+$/.test(m.memberName))
    .map((m) => ({ memberName: m.memberName, displayName: m.displayName || m.memberName }));
}

/** Sends text, a file, or both. The file is uploaded to Google Chat, so it lives in Google like any Chat attachment. */
export async function sendConversationMessage(
  orgId: string,
  userId: number,
  spaceId: string,
  text: string,
  file?: ChatFileUpload,
  mentions: unknown = [],
): Promise<ChatMessage> {
  const trimmed = mentionText(text, mentions).trim();
  if (!trimmed && !file) {
    throw new Error('Message text cannot be empty');
  }
  if (trimmed.length > 40000) {
    throw new Error('Message exceeds maximum length of 40,000 characters');
  }
  const parent = spaceName(spaceId);
  const chat = await getAuthenticatedChatClient(orgId, userId);
  const targets = mentionedMembers(trimmed);
  if (targets.length > 0) {
    // Never trust client IDs, email aliases, or a cached picker list. Validate before uploading a file.
    const members = new Set((await listConversationMembers(orgId, userId, spaceId)).map((m) => m.memberName));
    if (targets.some((name) => !members.has(name))) {
      throw new Error('A mentioned person is no longer a member of this conversation. Remove the mention and try again.');
    }
  }
  try {
    const requestBody: { text?: string; attachment?: Array<{ attachmentDataRef: unknown }> } = {};
    if (trimmed) requestBody.text = trimmed;
    if (file) {
      const uploaded = await chat.media.upload({
        parent,
        requestBody: { filename: file.originalname },
        media: { mimeType: file.mimetype || 'application/octet-stream', body: Readable.from(file.buffer) },
      });
      if (!uploaded.data.attachmentDataRef) throw new Error('Google Chat did not accept the file');
      requestBody.attachment = [{ attachmentDataRef: uploaded.data.attachmentDataRef }];
    }
    const res = await chat.spaces.messages.create({ parent, requestBody: requestBody as never });
    return toChatMessage(res.data);
  } catch (err) {
    // Being able to read but not post means Google still treats this person as invited. Google only
    // lets the invitation be accepted in Google Chat itself, not through the API.
    if (extractGaxiosDetails(err).httpStatus === 403) {
      const isPersonal = (await ChatDirectConversation.count({ where: { organizationId: orgId, spaceId } })) > 0;
      throw new Error(
        isPersonal
          ? CHAT_REQUEST_PENDING
          : "You can't post in this conversation. Ask someone in it to add you.",
      );
    }
    throw googleFailure('conversation_messages_create', err, 'Failed to send the message');
  }
}

/**
 * Streams a file uploaded to a Chat message. Google checks the person's own access, so they only
 * get files from conversations they are in.
 */
export async function downloadAttachment(
  orgId: string,
  userId: number,
  spaceId: string,
  resourceName: string,
): Promise<Readable> {
  spaceName(spaceId);
  if (!resourceName || resourceName.length > 4000) {
    throw new Error('Invalid attachment');
  }
  const chat = await getAuthenticatedChatClient(orgId, userId);
  try {
    const res = await chat.media.download({ resourceName, alt: 'media' }, { responseType: 'stream' });
    return res.data as unknown as Readable;
  } catch (err) {
    throw googleFailure('attachment_download', err, 'The file could not be downloaded');
  }
}

export async function listColleagues(orgId: string, userId: number): Promise<{ id: number; name: string }[]> {
  const users = await User.findAll({
    where: { organizationId: orgId, status: 'ACTIVE', deletionScheduledFor: null, id: { [Op.ne]: userId } },
    attributes: ['id', 'name'],
    order: [['name', 'ASC']],
  });
  return users.map((u) => ({ id: u.id, name: u.name }));
}
