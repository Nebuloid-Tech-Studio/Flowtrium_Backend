import { ChatRead } from '../models/chat-read.model';
import { getAuthenticatedChatClient } from './google-chat.service';
import { getSelfMemberName, listConversations } from './google-chat-conversations.service';

export interface UnreadConversation {
  spaceId: string;
  displayName: string;
  senderName: string;
  text: string;
  createTime: string;
}

export interface UnreadSummary {
  total: number;
  conversations: UnreadConversation[];
}

const EMPTY: UnreadSummary = { total: 0, conversations: [] };
// Google is asked at most this often per person; the page checks every 30 seconds.
const CACHE_MS = 20_000;
// Enough for everyday use without asking Google about hundreds of conversations.
const MAX_CONVERSATIONS = 25;
const cache = new Map<string, { at: number; value: UnreadSummary }>();

/**
 * Conversations whose newest message came from someone else after the person last read them.
 * A conversation seen for the first time counts as read from now, so old history isn't "unread".
 */
export async function getUnreadSummary(orgId: string, userId: number): Promise<UnreadSummary> {
  const key = `${orgId}:${userId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const { conversations, self } = await listConversations(orgId, userId);
  const open = conversations.filter((c) => !c.pending).slice(0, MAX_CONVERSATIONS);
  if (open.length === 0) {
    cache.set(key, { at: Date.now(), value: EMPTY });
    return EMPTY;
  }

  const me = self ?? (await getSelfMemberName(orgId, userId));
  const reads = await ChatRead.findAll({ where: { userId, spaceId: open.map((c) => c.spaceId) } });
  const readAt = new Map(reads.map((r) => [r.spaceId, r.lastReadAt.getTime()]));
  const firstSeen = open.filter((c) => !readAt.has(c.spaceId));
  if (firstSeen.length) {
    const now = new Date();
    await ChatRead.bulkCreate(
      firstSeen.map((c) => ({ organizationId: orgId, userId, spaceId: c.spaceId, lastReadAt: now })),
      { ignoreDuplicates: true },
    );
    for (const c of firstSeen) readAt.set(c.spaceId, now.getTime());
  }

  const chat = await getAuthenticatedChatClient(orgId, userId);
  const latest = await Promise.all(
    open.map(async (c) => {
      try {
        const res = await chat.spaces.messages.list({
          parent: `spaces/${c.spaceId}`,
          pageSize: 1,
          orderBy: 'createTime desc',
        });
        return { conversation: c, message: res.data.messages?.[0] ?? null };
      } catch {
        // A conversation Google won't read right now just doesn't count as unread.
        return { conversation: c, message: null };
      }
    }),
  );

  const unread: UnreadConversation[] = [];
  for (const { conversation, message } of latest) {
    if (!message?.createTime) continue;
    const fromMe = !!me && message.sender?.name === me;
    if (fromMe) continue;
    if (new Date(message.createTime).getTime() <= (readAt.get(conversation.spaceId) ?? 0)) continue;
    unread.push({
      spaceId: conversation.spaceId,
      displayName: conversation.displayName,
      senderName: message.sender?.displayName || conversation.displayName,
      text: message.text?.slice(0, 140) || (message.attachment?.length ? 'Sent a file' : ''),
      createTime: message.createTime,
    });
  }
  unread.sort((a, b) => b.createTime.localeCompare(a.createTime));
  const value = { total: unread.length, conversations: unread };
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Marks a conversation read now and drops the cached summary so badges update at once. */
export async function markConversationRead(orgId: string, userId: number, spaceId: string): Promise<void> {
  const [row] = await ChatRead.findOrCreate({
    where: { userId, spaceId },
    defaults: { organizationId: orgId, userId, spaceId, lastReadAt: new Date() },
  });
  await row.update({ lastReadAt: new Date() });
  cache.delete(`${orgId}:${userId}`);
}
