import { mentionText, mentionedMembers } from '../services/google-chat-mentions';

const mockMembers = jest.fn();
const mockCreate = jest.fn();
const mockMessages = jest.fn();
const mockUpload = jest.fn();
const mockCredential = jest.fn();
const mockCompanySpace = jest.fn();
const mockSetCredentials = jest.fn();
jest.mock('googleapis', () => ({ google: {
  auth: { OAuth2: jest.fn().mockImplementation(() => ({ setCredentials: mockSetCredentials })) },
  chat: jest.fn(() => ({
    spaces: { members: { list: mockMembers }, messages: { create: mockCreate, list: mockMessages } },
    media: { upload: mockUpload },
  })),
} }));
jest.mock('../models/user.model', () => ({ User: {} }));
jest.mock('../models/chat-direct-conversation.model', () => ({ ChatDirectConversation: { count: jest.fn().mockResolvedValue(0) } }));
jest.mock('../models/chat-space.model', () => ({ ChatSpace: {} }));
jest.mock('../models/chat-space-invite.model', () => ({ ChatSpaceInvite: {} }));
jest.mock('../models/organization-chat-space.model', () => ({ OrganizationChatSpace: { findOne: (...args: unknown[]) => mockCompanySpace(...args) } }));
jest.mock('../models/organization.model', () => ({ OrganizationSetting: {} }));
jest.mock('../models/user-google-chat-credential.model', () => ({ UserGoogleChatCredential: { findOne: (...args: unknown[]) => mockCredential(...args) } }));
jest.mock('../utils/crypto', () => ({ encrypt: (value: string) => value, decrypt: (value: string) => value }));
jest.mock('../utils/oauth-state', () => ({ generateState: jest.fn() }));
jest.mock('../services/google-drive.service', () => ({
  extractGaxiosDetails: (err: { status?: number }) => ({ httpStatus: err.status }),
  logGoogleApiError: jest.fn(),
}));
jest.mock('../services/google-chat-unread.service', () => ({ getUnreadSummary: jest.fn(), markConversationRead: jest.fn() }));

import { listConversationMembers, listConversationMessages, sendConversationMessage } from '../services/google-chat-conversations.service';
import { listMembers, REQUIRED_CHAT_SCOPES } from '../services/google-chat.service';
import * as controller from '../controllers/google-chat-conversations.controller';
import type { AuthRequest } from '../types';
import type { Response } from 'express';

const joined = (id: string, name = 'Sam Lee', state = 'JOINED', type = 'HUMAN') => ({
  member: { name: `users/${id}`, displayName: name, type }, state,
});
const selected = { startIndex: 3, length: 8, memberName: 'users/123' };
const file = { originalname: 'review.pdf', mimetype: 'application/pdf', buffer: Buffer.from('file') };
const originalEnv = process.env;

beforeEach(() => {
  jest.clearAllMocks();
  process.env = { ...originalEnv, GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test', GOOGLE_CHAT_REDIRECT_URI: 'http://localhost/callback' };
  mockCredential.mockResolvedValue({
    status: 'CONNECTED', encryptedAccessToken: 'test-user-token', encryptedRefreshToken: 'test-refresh',
    tokenExpiresAt: new Date(Date.now() + 3600000), scopes: REQUIRED_CHAT_SCOPES.join(' '),
  });
  mockMembers.mockReset().mockResolvedValue({ data: { memberships: [joined('123'), joined('456')] } });
  mockCreate.mockReset().mockResolvedValue({ data: { name: 'spaces/SPACE/messages/new', text: 'sent' } });
  mockUpload.mockReset().mockResolvedValue({ data: { attachmentDataRef: { resourceName: 'uploaded' } } });
});
afterAll(() => { process.env = originalEnv; });

describe('Google Chat mention identity and access', () => {
  it('paginates the selected conversation, excludes invited/bot/email/group identities, and uses the caller credential', async () => {
    mockMembers.mockResolvedValueOnce({ data: { memberships: [joined('123'), joined('999', 'Bot', 'JOINED', 'BOT')], nextPageToken: 'next' } })
      .mockResolvedValueOnce({ data: { memberships: [joined('456'), joined('789', 'Invited', 'INVITED'), joined('sam@example.com'), { groupMember: { name: 'groups/1' }, state: 'JOINED' }] } });
    expect(await listConversationMembers('org-a', 12, 'SPACE')).toEqual([
      { memberName: 'users/123', displayName: 'Sam Lee' }, { memberName: 'users/456', displayName: 'Sam Lee' },
    ]);
    expect(mockMembers).toHaveBeenNthCalledWith(2, { parent: 'spaces/SPACE', pageSize: 1000, pageToken: 'next' });
    expect(mockCredential).toHaveBeenCalledWith({ where: { organizationId: 'org-a', userId: 12 } });
    expect(mockSetCredentials).toHaveBeenCalledWith({ access_token: 'test-user-token' });
    expect(mockCompanySpace).not.toHaveBeenCalled();
  });

  it('keeps the existing organization-member API working', async () => {
    mockCompanySpace.mockResolvedValue({ spaceId: 'COMPANY' });
    await listMembers('org-a', 12);
    expect(mockCompanySpace).toHaveBeenCalledWith({ where: { organizationId: 'org-a' } });
    expect(mockMembers).toHaveBeenCalledWith(expect.objectContaining({ parent: 'spaces/COMPANY' }));
  });

  it('sends genuine mentions for multiple identical display names, preserving leading-offset positions', async () => {
    await sendConversationMessage('org-a', 12, 'SPACE', '   @Sam Lee and @Sam Lee ', undefined, [selected, { startIndex: 16, length: 8, memberName: 'users/456' }]);
    expect(mockCreate).toHaveBeenCalledWith({ parent: 'spaces/SPACE', requestBody: { text: '<users/123> and <users/456>' } });
  });

  it('carries mentions alongside file uploads', async () => {
    await sendConversationMessage('org-a', 12, 'SPACE', 'Hi @Sam Lee', file, [selected]);
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockCreate).toHaveBeenCalledWith({ parent: 'spaces/SPACE', requestBody: { text: 'Hi <users/123>', attachment: [{ attachmentDataRef: { resourceName: 'uploaded' } }] } });
  });

  it('rechecks membership on send and rejects stale, forged, email and @all targets before uploading', async () => {
    for (const target of ['users/888', 'users/sam@example.com', 'users/all']) {
      await expect(sendConversationMessage('org-a', 12, 'SPACE', `Hi <${target}>`, file)).rejects.toThrow('no longer a member');
    }
    mockMembers.mockResolvedValue({ data: { memberships: [] } });
    await expect(sendConversationMessage('org-a', 12, 'SPACE', 'Hi @Sam Lee', file, [selected])).rejects.toThrow('no longer a member');
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('fails closed on member-list access failure, while plain text and file-only sends still work', async () => {
    mockMembers.mockRejectedValue({ status: 403 });
    await expect(listConversationMembers('org-a', 12, 'SPACE')).rejects.toThrow('permission');
    await expect(sendConversationMessage('org-a', 12, 'SPACE', 'Hi @Sam Lee', file, [selected])).rejects.toThrow('permission');
    expect(mockUpload).not.toHaveBeenCalled();
    await sendConversationMessage('org-a', 12, 'SPACE', 'ordinary @Sam Lee');
    await sendConversationMessage('org-a', 12, 'SPACE', '', file);
    expect(mockCreate).toHaveBeenNthCalledWith(1, { parent: 'spaces/SPACE', requestBody: { text: 'ordinary @Sam Lee' } });
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid conversation IDs and malformed/overlapping selections', async () => {
    await expect(listConversationMembers('org-a', 12, '../OTHER')).rejects.toThrow('Invalid conversation');
    for (const mentions of [{}, [null], [{ ...selected, startIndex: -1 }], [{ ...selected, length: 99 }], [selected, selected]]) {
      expect(() => mentionText('Hi @Sam Lee', mentions)).toThrow('Invalid mentions');
    }
    expect(mockMembers).not.toHaveBeenCalled();
    expect(mentionedMembers('plain @Sam')).toEqual([]);
  });

  it('preserves received annotations at index zero and attachment/message metadata', async () => {
    const raw = {
      name: 'spaces/SPACE/messages/1', text: '@Sam Lee review', createTime: '2026-12-04T10:00:00Z',
      sender: { name: 'users/456', displayName: 'Sam Lee' }, thread: { name: 'thread' },
      annotations: [{ type: 'USER_MENTION', length: 8, userMention: { user: { name: 'users/123', displayName: 'Sam Lee' } } }, { type: 'RICH_LINK', length: 0 }],
      attachment: [{ contentName: 'review.pdf', attachmentDataRef: { resourceName: 'uploaded' } }],
    };
    mockMessages.mockResolvedValue({ data: { messages: [raw], nextPageToken: 'older' } });
    const page = await listConversationMessages('org-a', 12, 'SPACE');
    expect(page.nextPageToken).toBe('older');
    expect(page.messages[0].mentions).toEqual([{ startIndex: 0, length: 8, memberName: 'users/123', displayName: 'Sam Lee' }]);
    expect(page.messages[0].attachments?.[0].resourceName).toBe('uploaded');
    mockCreate.mockResolvedValue({ data: raw });
    expect((await sendConversationMessage('org-a', 12, 'SPACE', 'plain')).mentions).toEqual(page.messages[0].mentions);
  });
});

describe('Google Chat mention request permissions and multipart handling', () => {
  function request(body: unknown = {}, upload = false) {
    return { user: { orgId: 'org-a', userId: 12 }, params: { spaceId: 'SPACE' }, body, ...(upload ? { file } : {}) } as unknown as AuthRequest;
  }
  function response() {
    const res = { status: jest.fn(), json: jest.fn() };
    res.status.mockReturnValue(res);
    return res as unknown as Response;
  }

  it('retains connection and scope gates for the member picker', async () => {
    const res = response();
    mockCredential.mockResolvedValueOnce(null);
    await controller.listMembers(request(), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(400);
    mockCredential.mockResolvedValueOnce({ status: 'CONNECTED', scopes: '' });
    await controller.listMembers(request(), res, jest.fn());
    expect(res.json).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining('permissions are missing') }));
    expect(mockMembers).not.toHaveBeenCalled();
  });

  it('parses multipart mentions and rejects malformed JSON without sending or uploading', async () => {
    const res = response();
    await controller.sendMessage(request({ text: 'Hi @Sam Lee', mentions: JSON.stringify([selected]) }, true), res, jest.fn());
    expect(res.status).toHaveBeenLastCalledWith(201);
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ requestBody: expect.objectContaining({ text: 'Hi <users/123>' }) }));
    mockCreate.mockClear();
    mockUpload.mockClear();
    await controller.sendMessage(request({ text: 'Hi', mentions: '{broken' }, true), res, jest.fn());
    expect(res.status).toHaveBeenLastCalledWith(400);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUpload).not.toHaveBeenCalled();
  });
});
