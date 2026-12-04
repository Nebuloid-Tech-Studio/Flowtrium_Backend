import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import { getUserCredential, missingChatScopes } from '../services/google-chat.service';
import * as conversations from '../services/google-chat-conversations.service';
import { getUnreadSummary, markConversationRead } from '../services/google-chat-unread.service';

type Handler = (req: AuthRequest, orgId: string, userId: number) => Promise<{ data: unknown; message: string; status?: number }>;

// Every conversation endpoint needs a connected Google Chat account and reports failures the same way.
function handle(handler: Handler) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { orgId, userId } = req.user!;
      const credential = await getUserCredential(orgId, userId);
      if (!credential || credential.status !== 'CONNECTED') {
        sendError(res, 'Google Chat is not connected. Please connect Google Chat first.', 400);
        return;
      }
      if (missingChatScopes(credential.scopes).length > 0) {
        sendError(res, conversations.CHAT_PERMISSIONS_MISSING, 400);
        return;
      }
      const result = await handler(req, orgId, userId);
      sendSuccess(res, result.data, result.message, result.status ?? 200);
    } catch (err) {
      if (err instanceof Error) {
        sendError(res, err.message, 400);
        return;
      }
      next(err);
    }
  };
}

export const list = handle(async (_req, orgId, userId) => ({
  data: await conversations.listConversations(orgId, userId),
  message: 'Conversations fetched successfully',
}));

export const openDirectMessage = handle(async (req, orgId, userId) => {
  const targetUserId = Number(req.body?.userId);
  if (!Number.isInteger(targetUserId) || targetUserId < 1) {
    throw new Error('A valid user is required');
  }
  return {
    data: await conversations.openDirectMessage(orgId, userId, targetUserId),
    message: 'Chat opened',
  };
});

export const createSpace = handle(async (req, orgId, userId) => {
  const { name, memberIds } = req.body ?? {};
  if (typeof name !== 'string') {
    throw new Error('Space name is required');
  }
  const ids = Array.isArray(memberIds) ? memberIds.map(Number) : [];
  if (ids.some((id) => !Number.isInteger(id) || id < 1)) {
    throw new Error('Invalid member list');
  }
  return {
    data: await conversations.createSpace(orgId, userId, name, ids),
    message: 'Space created',
    status: 201,
  };
});

export const listMessages = handle(async (req, orgId, userId) => ({
  data: await conversations.listConversationMessages(
    orgId,
    userId,
    req.params.spaceId as string,
    req.query.pageToken as string | undefined,
  ),
  message: 'Messages fetched successfully',
}));

export const listMembers = handle(async (req, orgId, userId) => ({
  data: { members: await conversations.listConversationMembers(orgId, userId, req.params.spaceId as string) },
  message: 'Members fetched successfully',
}));

export const sendMessage = handle(async (req, orgId, userId) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  let mentions: unknown = req.body?.mentions ?? [];
  if (typeof mentions === 'string') {
    try { mentions = JSON.parse(mentions); } catch { throw new Error('Invalid mentions'); }
  }
  const file = req.file
    ? { originalname: req.file.originalname, mimetype: req.file.mimetype, buffer: req.file.buffer }
    : undefined;
  if (!text.trim() && !file) {
    throw new Error('Message text is required');
  }
  return {
    data: await conversations.sendConversationMessage(orgId, userId, req.params.spaceId as string, text, file, mentions),
    message: 'Message sent',
    status: 201,
  };
});
export async function downloadAttachment(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { orgId, userId } = req.user!;
    const credential = await getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Chat is not connected. Please connect Google Chat first.', 400);
      return;
    }
    const resource = typeof req.query.resource === 'string' ? req.query.resource : '';
    const fileName = (typeof req.query.name === 'string' ? req.query.name : 'file').replace(/["\\\r\n]/g, '_');
    const stream = await conversations.downloadAttachment(orgId, userId, req.params.spaceId as string, resource);
    // Always a download, never shown in the browser.
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    stream.on('error', () => {
      if (!res.headersSent) sendError(res, 'The file could not be downloaded', 502);
      else res.destroy();
    });
    stream.pipe(res);
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

/** Unread chats for the badge and pop-up. Not connected (or a Google hiccup) simply means nothing unread. */
export async function unread(req: AuthRequest, res: Response): Promise<void> {
  const { orgId, userId } = req.user!;
  try {
    const credential = await getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED' || missingChatScopes(credential.scopes).length > 0) {
      sendSuccess(res, { total: 0, conversations: [] }, 'Google Chat not connected');
      return;
    }
    sendSuccess(res, await getUnreadSummary(orgId, userId), 'Unread chats');
  } catch {
    sendSuccess(res, { total: 0, conversations: [] }, 'Unread chats unavailable');
  }
}

export const markRead = handle(async (req, orgId, userId) => {
  const spaceId = req.params.spaceId as string;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(spaceId)) throw new Error('Invalid conversation');
  await markConversationRead(orgId, userId, spaceId);
  return { data: null, message: 'Marked as read' };
});

export const listColleagues = handle(async (_req, orgId, userId) => ({
  data: { colleagues: await conversations.listColleagues(orgId, userId) },
  message: 'Colleagues fetched successfully',
}));
