import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import { verifyState } from '../utils/oauth-state';
import { extractGaxiosDetails, logGoogleApiError } from '../services/google-drive.service';
import * as googleCalendarService from '../services/google-calendar.service';

function getFrontendUrl(): string {
  return (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export function isConfigured(_req: AuthRequest, res: Response, next: NextFunction): void {
  if (!googleCalendarService.isGoogleConfigured()) {
    sendError(res, 'Google Calendar integration is not configured', 503);
    return;
  }
  next();
}

export async function connect(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user!.userId;
    const orgId = req.user!.orgId;

    const authorizationUrl = googleCalendarService.getAuthorizationUrl(userId, orgId);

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
  const redirectBase = `${frontendBase}/settings/integrations`;

  const code = req.query.code as string | undefined;
  const state = req.query.state as string | undefined;
  const error = req.query.error as string | undefined;

  if (error) {
    console.error('[GoogleCalendar:callback] Google returned error:', error);
    res.redirect(`${redirectBase}?googleCalendar=error`);
    return;
  }

  if (!code || !state) {
    console.error('[GoogleCalendar:callback] Missing code or state');
    res.redirect(`${redirectBase}?googleCalendar=error`);
    return;
  }

  let verified: ReturnType<typeof verifyState>;
  try {
    verified = verifyState(state);
  } catch (err) {
    console.error('[GoogleCalendar:callback] state_verification failed:', err instanceof Error ? err.message : err);
    res.redirect(`${redirectBase}?googleCalendar=error`);
    return;
  }

  let tokens;
  try {
    tokens = await googleCalendarService.exchangeCode(code);
  } catch (err) {
    const details = extractGaxiosDetails(err);
    console.error('[GoogleCalendar:callback] token_exchange failed:', JSON.stringify(details));
    logGoogleApiError('[GoogleCalendar:callback] token_exchange', err);
    res.redirect(`${redirectBase}?googleCalendar=error`);
    return;
  }

  if (googleCalendarService.missingScopes(tokens.scopes).length > 0) {
    console.error('[GoogleCalendar:callback] Calendar permission not granted:', tokens.scopes.join(' '));
    res.redirect(`${redirectBase}?googleCalendar=missing_permissions`);
    return;
  }

  try {
    await googleCalendarService.persistCredential(
      verified.orgId,
      verified.userId,
      tokens,
    );
  } catch (err) {
    console.error('[GoogleCalendar:callback] persist_credential failed:', err instanceof Error ? err.message : err);
    if (err instanceof Error && err.stack) {
      console.error('[GoogleCalendar:callback] persist_credential stack:', err.stack);
    }
    res.redirect(`${redirectBase}?googleCalendar=error`);
    return;
  }

  res.redirect(`${redirectBase}?googleCalendar=connected`);
}

export async function status(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;
    await googleCalendarService.checkCredential(orgId, userId);
    const credential = await googleCalendarService.getUserCredential(orgId, userId);

    if (!credential) {
      sendSuccess(res, { connected: false, status: null }, 'No Google Calendar credential');
      return;
    }

    // Connected without the Calendar permission: nothing would work, so it needs reconnecting.
    if (credential.status === 'CONNECTED' && googleCalendarService.missingScopes(credential.scopes).length > 0) {
      sendSuccess(res, { connected: false, status: 'ERROR', reason: 'MISSING_PERMISSIONS' }, 'Google Calendar permission missing');
      return;
    }

    sendSuccess(res, {
      connected: credential.status === 'CONNECTED',
      status: credential.status,
    }, 'Google Calendar status fetched');
  } catch (err) {
    next(err);
  }
}

export async function disconnect(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    await googleCalendarService.disconnectCredential(orgId, userId);

    sendSuccess(res, null, 'Google Calendar disconnected successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'No Google Calendar credential found for this user') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function listCalendars(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleCalendarService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Calendar is not connected. Please connect Google Calendar first.', 400);
      return;
    }

    const calendars = await googleCalendarService.listCalendars(orgId, userId);

    sendSuccess(res, { calendars }, 'Calendars fetched successfully');
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

export async function listEvents(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleCalendarService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Calendar is not connected. Please connect Google Calendar first.', 400);
      return;
    }

    const { calendarId, timeMin, timeMax, maxResults, pageToken } = req.query;

    if (!calendarId || typeof calendarId !== 'string') {
      sendError(res, 'calendarId is required', 400);
      return;
    }

    const result = await googleCalendarService.listEvents(
      orgId,
      userId,
      calendarId,
      timeMin as string | undefined,
      timeMax as string | undefined,
      maxResults ? Number(maxResults) : undefined,
      pageToken as string | undefined,
    );

    sendSuccess(res, result, 'Events fetched successfully');
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

export async function createEvent(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleCalendarService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Calendar is not connected. Please connect Google Calendar first.', 400);
      return;
    }

    const { calendarId, summary, description, location, start, end, recurrence } = req.body;

    if (!calendarId || typeof calendarId !== 'string') {
      sendError(res, 'calendarId is required', 400);
      return;
    }

    if (!summary || typeof summary !== 'string') {
      sendError(res, 'summary is required', 400);
      return;
    }

    if (!start || typeof start !== 'string') {
      sendError(res, 'start (ISO datetime) is required', 400);
      return;
    }

    if (!end || typeof end !== 'string') {
      sendError(res, 'end (ISO datetime) is required', 400);
      return;
    }

    const attendeeUserIds = Array.isArray(req.body?.attendeeUserIds)
      ? (req.body.attendeeUserIds as unknown[]).map(Number).filter((id) => Number.isInteger(id) && id > 0)
      : undefined;

    const event = await googleCalendarService.createEvent(orgId, userId, calendarId, {
      summary,
      description,
      location,
      start,
      end,
      recurrence,
      attendeeUserIds,
    });

    sendSuccess(res, event, 'Event created successfully', 201);
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

export async function updateEvent(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleCalendarService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Calendar is not connected. Please connect Google Calendar first.', 400);
      return;
    }

    const { eventId } = req.params as { eventId: string };
    const { calendarId, summary, description, location, start, end, recurrence } = req.body;

    if (!calendarId || typeof calendarId !== 'string') {
      sendError(res, 'calendarId is required', 400);
      return;
    }

    const event = await googleCalendarService.updateEvent(orgId, userId, calendarId, eventId, {
      summary,
      description,
      location,
      start,
      end,
      recurrence,
    });

    sendSuccess(res, event, 'Event updated successfully');
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}

export async function deleteEvent(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.userId;

    const credential = await googleCalendarService.getUserCredential(orgId, userId);
    if (!credential || credential.status !== 'CONNECTED') {
      sendError(res, 'Google Calendar is not connected. Please connect Google Calendar first.', 400);
      return;
    }

    const { eventId } = req.params as { eventId: string };
    const { calendarId } = req.query;

    if (!calendarId || typeof calendarId !== 'string') {
      sendError(res, 'calendarId is required', 400);
      return;
    }

    await googleCalendarService.deleteEvent(orgId, userId, calendarId, eventId);

    sendSuccess(res, null, 'Event deleted successfully');
  } catch (err) {
    if (err instanceof Error) {
      sendError(res, err.message, 400);
      return;
    }
    next(err);
  }
}
