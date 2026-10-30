import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { encrypt, decrypt } from '../utils/crypto';
import { generateState } from '../utils/oauth-state';
import { UserGoogleCalendarCredential } from '../models/user-google-calendar-credential.model';
import { extractGaxiosDetails, logGoogleApiError } from './google-drive.service';
import { OrganizationSetting } from '../models/organization.model';
import { User } from '../models/user.model';

/**
 * Google needs to know which timezone a time is in. A time that carries its own offset
 * ("...Z" or "+05:30") is sent as is; a bare one is read in the organization's timezone.
 */
/** Emails of active colleagues in this organization; anyone else is ignored. */
async function attendeeEmails(orgId: string, userIds?: number[]): Promise<Array<{ email: string }> | undefined> {
  const ids = [...new Set((userIds ?? []).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 50);
  if (ids.length === 0) return undefined;
  const users = await User.findAll({ where: { id: ids, organizationId: orgId, status: 'ACTIVE' }, attributes: ['email'] });
  return users.map((u) => ({ email: u.email }));
}

async function eventTime(orgId: string, dateTime: string): Promise<{ dateTime: string; timeZone?: string }> {
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(dateTime)) return { dateTime };
  const organization = await OrganizationSetting.findByPk(orgId, { attributes: ['timezone'] });
  return { dateTime, timeZone: organization?.timezone || 'Asia/Kolkata' };
}

const SCOPES = [
  'https://www.googleapis.com/auth/calendar',
];

const TOKEN_SAFETY_BUFFER_MS = 5 * 60 * 1000;

/**
 * The Calendar permissions a connection lacks. Google's consent screen lets people untick boxes;
 * a connection without them looks connected while every action is refused.
 */
export function missingScopes(scopes: string[] | string | null | undefined): string[] {
  const granted = new Set(Array.isArray(scopes) ? scopes : (scopes ?? '').split(' ').filter(Boolean));
  return SCOPES.filter((s) => !granted.has(s));
}

function getOAuth2Client(): OAuth2Client {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_CALENDAR_REDIRECT_URI || process.env.GOOGLE_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error('Google OAuth configuration is incomplete. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_CALENDAR_REDIRECT_URI.');
  }

  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

export function isGoogleConfigured(): boolean {
  return !!(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    (process.env.GOOGLE_CALENDAR_REDIRECT_URI || process.env.GOOGLE_REDIRECT_URI)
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
}

export async function exchangeCode(code: string): Promise<TokenExchangeResult> {
  const oauth2Client = getOAuth2Client();
  let tokens;
  try {
    const result = await oauth2Client.getToken(code);
    tokens = result.tokens;
  } catch (err) {
    logGoogleApiError('[GoogleCalendar] token_exchange', err);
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

async function refreshAccessToken(
  orgId: string,
  userId: number,
  credential: UserGoogleCalendarCredential,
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
      throw new Error('Google Calendar refresh token is invalid or revoked. Please reconnect.');
    }

    throw new Error('Failed to refresh Google Calendar access token');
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
  const credential = await UserGoogleCalendarCredential.findOne({
    where: { organizationId: orgId, userId },
  });

  if (!credential) {
    throw new Error('No Google Calendar credential found for this user. Please connect Google Calendar first.');
  }

  if (credential.status === 'DISCONNECTED') {
    throw new Error('Your Google Calendar connection is disconnected. Please reconnect.');
  }

  if (credential.status === 'ERROR') {
    throw new Error('Your Google Calendar connection has an error. Please reconnect.');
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

export async function getAuthenticatedCalendarClient(orgId: string, userId: number) {
  const accessToken = await getValidAccessToken(orgId, userId);
  const oauth2Client = getOAuth2Client();
  oauth2Client.setCredentials({ access_token: accessToken });
  return google.calendar({ version: 'v3', auth: oauth2Client });
}

export async function persistCredential(
  orgId: string,
  userId: number,
  tokens: TokenExchangeResult,
): Promise<UserGoogleCalendarCredential> {
  const encryptedAccess = encrypt(tokens.accessToken);
  const encryptedRefresh = tokens.refreshToken ? encrypt(tokens.refreshToken) : null;

  const [credential] = await UserGoogleCalendarCredential.findOrCreate({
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

export async function getUserCredential(orgId: string, userId: number): Promise<UserGoogleCalendarCredential | null> {
  return UserGoogleCalendarCredential.findOne({
    where: { organizationId: orgId, userId },
  });
}

export async function disconnectCredential(orgId: string, userId: number): Promise<void> {
  const credential = await UserGoogleCalendarCredential.findOne({
    where: { organizationId: orgId, userId },
  });

  if (!credential) {
    throw new Error('No Google Calendar credential found for this user');
  }

  // The token is not revoked at Google: revoking one token cancels the account's whole grant
  // for this app, which would also break Drive and Chat connected with the same account.
  await credential.update({
    status: 'DISCONNECTED',
    encryptedAccessToken: null,
    encryptedRefreshToken: null,
    tokenExpiresAt: null,
  });
}

export interface CalendarListEntry {
  id: string;
  summary: string;
  description: string | null;
  primary: boolean;
  accessRole: string;
}

export async function listCalendars(
  orgId: string,
  userId: number,
): Promise<CalendarListEntry[]> {
  const calendar = await getAuthenticatedCalendarClient(orgId, userId);

  try {
    const response = await calendar.calendarList.list();

    return (response.data.items ?? []).map((cal) => ({
      id: cal.id ?? '',
      summary: cal.summary ?? '',
      description: cal.description ?? null,
      primary: cal.primary ?? false,
      accessRole: cal.accessRole ?? '',
    }));
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 403) {
      throw new Error('You do not have permission to list calendars.');
    }

    logGoogleApiError('[GoogleCalendar] calendar_list', err);
    throw new Error('Failed to list Google Calendar calendars');
  }
}

async function validateCalendarAccess(
  orgId: string,
  userId: number,
  calendarId: string,
): Promise<void> {
  const calendars = await listCalendars(orgId, userId);
  const found = calendars.some((cal) => cal.id === calendarId);
  if (!found) {
    throw new Error('Calendar not found or you do not have access to this calendar.');
  }
}

export interface CalendarEvent {
  id: string;
  summary: string;
  description: string | null;
  location: string | null;
  start: string;
  end: string;
  status: string;
  htmlLink: string | null;
  recurrence: string[] | null;
}

export async function listEvents(
  orgId: string,
  userId: number,
  calendarId: string,
  timeMin?: string,
  timeMax?: string,
  maxResults?: number,
  pageToken?: string,
): Promise<{ events: CalendarEvent[]; nextPageToken?: string }> {
  await validateCalendarAccess(orgId, userId, calendarId);

  const calendar = await getAuthenticatedCalendarClient(orgId, userId);

  try {
    const response = await calendar.events.list({
      calendarId,
      timeMin: timeMin ?? undefined,
      timeMax: timeMax ?? undefined,
      maxResults: maxResults ?? 50,
      singleEvents: true,
      orderBy: 'startTime',
      pageToken: pageToken ?? undefined,
    });

    const events: CalendarEvent[] = (response.data.items ?? []).map((ev) => ({
      id: ev.id ?? '',
      summary: ev.summary ?? '',
      description: ev.description ?? null,
      location: ev.location ?? null,
      start: ev.start?.dateTime ?? ev.start?.date ?? '',
      end: ev.end?.dateTime ?? ev.end?.date ?? '',
      status: ev.status ?? '',
      htmlLink: ev.htmlLink ?? null,
      recurrence: ev.recurrence ?? null,
    }));

    return {
      events,
      nextPageToken: response.data.nextPageToken ?? undefined,
    };
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 404) {
      throw new Error('Calendar not found. It may have been deleted.');
    }
    if (httpStatus === 403) {
      throw new Error('You do not have permission to read events from this calendar.');
    }

    logGoogleApiError('[GoogleCalendar] events_list', err);
    throw new Error('Failed to list Google Calendar events');
  }
}

export interface CreateEventRequest {
  summary: string;
  description?: string;
  location?: string;
  start: string;
  end: string;
  recurrence?: string[];
  /** Colleagues to invite; Google emails them and puts the event in their calendars. */
  attendeeUserIds?: number[];
}

export async function createEvent(
  orgId: string,
  userId: number,
  calendarId: string,
  eventData: CreateEventRequest,
): Promise<CalendarEvent> {
  await validateCalendarAccess(orgId, userId, calendarId);

  const calendar = await getAuthenticatedCalendarClient(orgId, userId);

  try {
    const response = await calendar.events.insert({
      calendarId,
      requestBody: {
        summary: eventData.summary,
        description: eventData.description,
        location: eventData.location,
        start: await eventTime(orgId, eventData.start),
        end: await eventTime(orgId, eventData.end),
        recurrence: eventData.recurrence,
        attendees: await attendeeEmails(orgId, eventData.attendeeUserIds),
      },
      // Invited people get Google's invitation email.
      sendUpdates: eventData.attendeeUserIds?.length ? 'all' : 'none',
    });

    const ev = response.data;
    return {
      id: ev.id ?? '',
      summary: ev.summary ?? '',
      description: ev.description ?? null,
      location: ev.location ?? null,
      start: ev.start?.dateTime ?? ev.start?.date ?? '',
      end: ev.end?.dateTime ?? ev.end?.date ?? '',
      status: ev.status ?? '',
      htmlLink: ev.htmlLink ?? null,
      recurrence: ev.recurrence ?? null,
    };
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 403) {
      throw new Error('You do not have permission to create events on this calendar.');
    }
    if (httpStatus === 400) {
      throw new Error('Invalid event data. Please check the event details.');
    }

    logGoogleApiError('[GoogleCalendar] events_create', err);
    throw new Error('Failed to create Google Calendar event');
  }
}

export interface UpdateEventRequest {
  summary?: string;
  description?: string;
  location?: string;
  start?: string;
  end?: string;
  recurrence?: string[];
}

export async function updateEvent(
  orgId: string,
  userId: number,
  calendarId: string,
  eventId: string,
  eventData: UpdateEventRequest,
): Promise<CalendarEvent> {
  await validateCalendarAccess(orgId, userId, calendarId);

  const calendar = await getAuthenticatedCalendarClient(orgId, userId);

  try {
    const requestBody: Record<string, unknown> = {};
    if (eventData.summary !== undefined) requestBody.summary = eventData.summary;
    if (eventData.description !== undefined) requestBody.description = eventData.description;
    if (eventData.location !== undefined) requestBody.location = eventData.location;
    if (eventData.start !== undefined) requestBody.start = await eventTime(orgId, eventData.start);
    if (eventData.end !== undefined) requestBody.end = await eventTime(orgId, eventData.end);
    if (eventData.recurrence !== undefined) requestBody.recurrence = eventData.recurrence;

    const response = await calendar.events.patch({
      calendarId,
      eventId,
      requestBody,
    });

    const ev = response.data;
    return {
      id: ev.id ?? '',
      summary: ev.summary ?? '',
      description: ev.description ?? null,
      location: ev.location ?? null,
      start: ev.start?.dateTime ?? ev.start?.date ?? '',
      end: ev.end?.dateTime ?? ev.end?.date ?? '',
      status: ev.status ?? '',
      htmlLink: ev.htmlLink ?? null,
      recurrence: ev.recurrence ?? null,
    };
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 404) {
      throw new Error('Event not found. It may have been deleted.');
    }
    if (httpStatus === 403) {
      throw new Error('You do not have permission to update events on this calendar.');
    }
    if (httpStatus === 400) {
      throw new Error('Invalid event data. Please check the event details.');
    }

    logGoogleApiError('[GoogleCalendar] events_update', err);
    throw new Error('Failed to update Google Calendar event');
  }
}

export async function deleteEvent(
  orgId: string,
  userId: number,
  calendarId: string,
  eventId: string,
): Promise<void> {
  await validateCalendarAccess(orgId, userId, calendarId);

  const calendar = await getAuthenticatedCalendarClient(orgId, userId);

  try {
    await calendar.events.delete({
      calendarId,
      eventId,
    });
  } catch (err) {
    const details = extractGaxiosDetails(err);
    const httpStatus = details.httpStatus as number | undefined;

    if (httpStatus === 404) {
      throw new Error('Event not found. It may have already been deleted.');
    }
    if (httpStatus === 403) {
      throw new Error('You do not have permission to delete events from this calendar.');
    }

    logGoogleApiError('[GoogleCalendar] events_delete', err);
    throw new Error('Failed to delete Google Calendar event');
  }
}
