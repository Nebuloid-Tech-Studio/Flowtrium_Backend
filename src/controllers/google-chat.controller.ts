import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import { verifyState } from '../utils/oauth-state';
import * as googleChatService from '../services/google-chat.service';
import { extractGaxiosDetails } from '../services/google-drive.service';

function getFrontendUrl(): string {
  return (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export function isConfigured(_req: AuthRequest, res: Response, next: NextFunction): void {
  if (!googleChatService.isGoogleConfigured()) {
    sendError(res, 'Google Chat integration is not configured', 503);
    return;
  }
  next();
}

export async function connect(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user!.userId;
    const orgId = req.user!.orgId;

    const authorizationUrl = googleChatService.getAuthorizationUrl(userId, orgId);

    sendSuccess(res, { authorizationUrl }, 'OAuth authorization URL generated');
  } catch (err) {
    if (err instanceof Error && err.message.includes('Google OAuth configuration')) {
      sendError(res, err.message, 503);
      return;
    }
    next(err);
  }
}

export async function callback(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const frontendBase = getFrontendUrl();
  // Back to Messages, which is where people connect Google Chat from.
  const redirectBase = `${frontendBase}/messages`;

  const code = req.query.code as string | undefined;
  const state = req.query.state as string | undefined;
  const error = req.query.error as string | undefined;

  if (error) {
    console.error('[GoogleChat:callback] Google returned error:', error);
    res.redirect(`${redirectBase}?googleChat=error`);
    return;
  }

  if (!code || !state) {
    console.error('[GoogleChat:callback] Missing code or state');
    res.redirect(`${redirectBase}?googleChat=error`);
    return;
  }

  let verified: ReturnType<typeof verifyState>;
  try {
    verified = verifyState(state);
  } catch (err) {
    console.error('[GoogleChat:callback] state_verification failed:', err instanceof Error ? err.message : err);
    res.redirect(`${redirectBase}?googleChat=error`);
    return;
  }

  let tokens;
  try {
    tokens = await googleChatService.exchangeCode(code);
  } catch (err) {
    console.error('[GoogleChat:callback] token_exchange failed:', err instanceof Error ? err.message : err);
    res.redirect(`${redirectBase}?googleChat=error`);
    return;
  }

  // Without the Chat permissions the connection would look fine while every action fails.
  if (googleChatService.missingChatScopes(tokens.scopes).length > 0) {
    console.error('[GoogleChat:callback] Chat permissions not granted:', tokens.scopes.join(' '));
    res.redirect(`${redirectBase}?googleChat=missing_permissions`);
    return;
  }

  try {
    await googleChatService.persistCredential(
      verified.orgId,
      verified.userId,
      tokens,
    );
  } catch (err) {
    console.error('[GoogleChat:callback] persist_credential failed:', err instanceof Error ? err.message : err);
    res.redirect(`${redirectBase}?googleChat=error`);
    return;
  }

  let membershipStatus: string | undefined;

  if (tokens.idToken) {
    try {
      const payload = JSON.parse(
        Buffer.from(tokens.idToken.split('.')[1], 'base64url').toString('utf8'),
      );
      const email = payload.email as string | undefined;

      if (!email) {
        console.error(
          '[GoogleChat:callback] auto_join skipped: id_token missing email claim',
        );
        membershipStatus = 'skipped_no_email';
      } else {
        const result = await googleChatService.autoJoinOrganizationSpace(
          verified.orgId,
          verified.userId,
          email,
        );
        membershipStatus = result.status === 'joined' ? 'joined' : result.status;
      }
    } catch (err) {
      const details = extractGaxiosDetails(err);
      console.error(
        `[GoogleChat:callback] auto_join failed: ${err instanceof Error ? err.message : String(err)}`,
        JSON.stringify(details),
      );
      membershipStatus = 'failed';
    }
  } else {
    membershipStatus = 'skipped_no_id_token';
  }

  const membershipParam = membershipStatus && membershipStatus !== 'joined'
    ? `&membership=${membershipStatus}`
    : '';
  res.redirect(`${redirectBase}?googleChat=connected${membershipParam}`);
}

export async function status(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;
    await googleChatService.checkCredential(orgId, userId);
    const credential = await googleChatService.getUserCredential(orgId, userId);

    if (!credential) {
      sendSuccess(res, { connected: false, status: null }, 'No Google Chat credential');
      return;
    }

    // A connection made without ticking the Chat permissions can't do anything; treat it as not connected.
    if (credential.status === 'CONNECTED' && googleChatService.missingChatScopes(credential.scopes).length > 0) {
      sendSuccess(res, { connected: false, status: 'MISSING_PERMISSIONS' }, 'Google Chat permissions missing');
      return;
    }

    sendSuccess(res, {
      connected: credential.status === 'CONNECTED',
      status: credential.status,
    }, 'Google Chat status fetched');
  } catch (err) {
    next(err);
  }
}

export async function disconnect(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    await googleChatService.disconnectCredential(orgId, userId);

    sendSuccess(res, null, 'Google Chat disconnected successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'No Google Chat credential found for this user') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function initialize(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleChatService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Chat is not connected. Please connect Google Chat first.', 400);
      return;
    }

    const space = await googleChatService.ensureOrganizationSpace(orgId, userId);

    sendSuccess(res, {
      spaceId: space.spaceId,
      displayName: space.displayName,
      spaceType: space.spaceType,
    }, 'Google Chat space initialized');
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

export async function listMessages(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleChatService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Chat is not connected. Please connect Google Chat first.', 400);
      return;
    }

    const { pageSize, pageToken } = req.query;

    const result = await googleChatService.listMessages(
      orgId,
      userId,
      pageSize ? Number(pageSize) : undefined,
      pageToken as string | undefined,
    );

    sendSuccess(res, result, 'Messages fetched successfully');
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

export async function sendMessage(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleChatService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Chat is not connected. Please connect Google Chat first.', 400);
      return;
    }

    const { text } = req.body;

    if (!text || typeof text !== 'string') {
      sendError(res, 'Message text is required', 400);
      return;
    }

    if (!text.trim()) {
      sendError(res, 'Message text cannot be empty or whitespace', 400);
      return;
    }

    const message = await googleChatService.sendMessage(orgId, userId, text);

    sendSuccess(res, message, 'Message sent successfully', 201);
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

export async function ensureMembership(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleChatService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Chat is not connected. Please connect Google Chat first.', 400);
      return;
    }

    const { email } = req.body;

    if (!email || typeof email !== 'string') {
      sendError(res, 'Email is required', 400);
      return;
    }

    if (!email.trim()) {
      sendError(res, 'Email cannot be empty or whitespace', 400);
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email.trim())) {
      sendError(res, 'Invalid email format', 400);
      return;
    }

    const member = await googleChatService.ensureMembership(orgId, userId, email.trim());

    sendSuccess(res, member, 'Membership ensured successfully');
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

export async function listMembers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleChatService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Chat is not connected. Please connect Google Chat first.', 400);
      return;
    }

    const members = await googleChatService.listMembers(orgId, userId);

    sendSuccess(res, { members }, 'Members fetched successfully');
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}
