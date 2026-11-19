import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import { isWorkzenOAuthConfigured } from '../config/workzen.config';
import * as workzenConnection from '../services/workzen-connection.service';
import { WorkzenFlowError } from '../services/workzen-connection.service';
import { suggestEmployees } from '../services/workzen-employee.service';
import { sendWorkzenFailure } from './workzen-data.controller';

function settingsUrl(): string {
  return `${(process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '')}/settings/integrations`;
}

export function isConfigured(_req: AuthRequest, res: Response, next: NextFunction): void {
  if (!isWorkzenOAuthConfigured()) {
    sendError(res, 'WorkZen integration is not configured', 503);
    return;
  }
  next();
}

export async function connect(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const authorizationUrl = await workzenConnection.startConnection(req.user!.userId, req.user!.orgId);
    sendSuccess(res, { authorizationUrl }, 'WorkZen authorisation URL generated');
  } catch (err) {
    if (err instanceof WorkzenFlowError && err.reason === 'not_configured') {
      sendError(res, 'WorkZen integration is not configured', 503);
      return;
    }
    next(err);
  }
}

/**
 * Public: WorkZen's browser redirects here. The state binds the callback to the organization and
 * user who started it. Only fixed reason codes go into the redirect, never codes, states or tokens.
 */
function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Sends the browser back to the Flowtrium frontend. This is a meta-refresh page, not a 302. WorkZen's
 * consent form arrives here through a redirect, and Chrome applies WorkZen's form-action policy to every
 * redirect in that chain. A meta refresh is an ordinary navigation, so that policy does not apply to it.
 * The target is built from configuration and fixed reason codes only.
 */
function sendReturnPage(res: Response, target: string): void {
  const href = escapeAttribute(target);
  res.status(200);
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  res.send(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">`
    + `<meta http-equiv="refresh" content="0; url=${href}">`
    + `<title>Returning to Flowtrium</title></head>`
    + `<body><p>Returning to Flowtrium. <a href="${href}">Continue</a></p></body></html>`,
  );
}

export async function callback(req: AuthRequest, res: Response): Promise<void> {
  const base = settingsUrl();
  const code = typeof req.query.code === 'string' ? req.query.code : undefined;
  const state = typeof req.query.state === 'string' ? req.query.state : undefined;

  if (typeof req.query.error === 'string') {
    console.error('[WorkZen:callback] authorisation not granted');
    sendReturnPage(res, `${base}?workzen=error&reason=provider_error`);
    return;
  }

  try {
    const { orgId } = await workzenConnection.completeConnection(code, state);
    sendReturnPage(res, `${base}?workzen=connected`);
    // Fire-and-forget: submit all active employees to WorkZen immediately after a fresh connection.
    // A failure here does not affect the connection; the Owner can retry via the sync button.
    suggestEmployees(orgId).catch((err) => {
      console.error('[WorkZen:callback] auto-suggest failed:', err instanceof Error ? err.message : err);
    });
  } catch (err) {
    const reason = err instanceof WorkzenFlowError ? err.reason : 'provider_error';
    const requestId = err instanceof WorkzenFlowError ? err.requestId : null;
    console.error(`[WorkZen:callback] failed: ${reason}${requestId ? ` requestId=${requestId}` : ''}`);
    sendReturnPage(res, `${base}?workzen=error&reason=${reason}`);
  }
}

export async function status(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const view = await workzenConnection.getConnectionStatus(req.user!.orgId);
    sendSuccess(res, view, 'WorkZen status fetched');
  } catch (err) {
    next(err);
  }
}

export async function disconnect(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  if (req.body?.confirm !== true) {
    sendError(res, 'Confirm the disconnection to continue', 400);
    return;
  }
  try {
    await workzenConnection.disconnectConnection(req.user!.orgId);
    sendSuccess(res, { status: 'DISCONNECTED' }, 'WorkZen disconnected');
  } catch (err) {
    if (err instanceof WorkzenFlowError && err.reason === 'not_connected') {
      sendError(res, 'WorkZen is not connected', 409);
      return;
    }
    if (err instanceof WorkzenFlowError && err.reason === 'revocation_failed') {
      // Credentials are kept so the disconnect can be retried safely. Nothing is marked as revoked.
      sendWorkzenFailure(res, err);
      return;
    }
    next(err);
  }
}
