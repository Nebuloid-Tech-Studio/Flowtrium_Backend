import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import { getUserCredential } from '../services/google-chat.service';
import * as conversations from '../services/google-chat-conversations.service';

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

export const sendMessage = handle(async (req, orgId, userId) => {
  const text = req.body?.text;
  if (typeof text !== 'string') {
    throw new Error('Message text is required');
  }
  return {
    data: await conversations.sendConversationMessage(orgId, userId, req.params.spaceId as string, text),
    message: 'Message sent',
    status: 201,
  };
});
export const listColleagues = handle(async (_req, orgId, userId) => ({
  data: { colleagues: await conversations.listColleagues(orgId, userId) },
  message: 'Colleagues fetched successfully',
}));
