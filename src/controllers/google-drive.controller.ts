import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import { verifyState } from '../utils/oauth-state';
import * as googleDriveService from '../services/google-drive.service';
import { IntegrationStatus } from '../types';

function getFrontendUrl(): string {
  return (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export function isConfigured(_req: AuthRequest, res: Response, next: NextFunction): void {
  if (!googleDriveService.isGoogleConfigured()) {
    sendError(res, 'Google Drive integration is not configured', 503);
    return;
  }
  next();
}

export async function connect(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user!.userId;
    const orgId = req.user!.orgId;

    const authorizationUrl = googleDriveService.getAuthorizationUrl(userId, orgId);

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
    console.error('[GoogleDrive:callback] Google returned error:', error);
    res.redirect(`${redirectBase}?googleDrive=error`);
    return;
  }

  if (!code || !state) {
    console.error('[GoogleDrive:callback] Missing code or state');
    res.redirect(`${redirectBase}?googleDrive=error`);
    return;
  }

  let verified: ReturnType<typeof verifyState>;
  try {
    verified = verifyState(state);
  } catch (err) {
    console.error('[GoogleDrive:callback] state_verification failed:', err instanceof Error ? err.message : err);
    res.redirect(`${redirectBase}?googleDrive=error`);
    return;
  }

  let tokens;
  try {
    tokens = await googleDriveService.exchangeCode(code);
  } catch (err) {
    console.error('[GoogleDrive:callback] token_exchange failed:', err instanceof Error ? err.message : err);
    res.redirect(`${redirectBase}?googleDrive=error`);
    return;
  }

  if (googleDriveService.missingScopes(tokens.scopes).length > 0) {
    console.error('[GoogleDrive:callback] Drive permission not granted:', tokens.scopes.join(' '));
    res.redirect(`${redirectBase}?googleDrive=missing_permissions`);
    return;
  }

  let driveInfo;
  try {
    driveInfo = await googleDriveService.getDriveUserInfoFromToken(tokens.accessToken);
  } catch (err) {
    console.error('[GoogleDrive:callback] drive_user_info failed:', err instanceof Error ? err.message : err);
    res.redirect(`${redirectBase}?googleDrive=error`);
    return;
  }

  try {
    await googleDriveService.persistIntegration(
      verified.orgId,
      verified.userId,
      tokens,
      driveInfo,
    );
  } catch (err) {
    console.error('[GoogleDrive:callback] persist_integration failed:', err instanceof Error ? err.message : err);
    res.redirect(`${redirectBase}?googleDrive=error`);
    return;
  }

  try {
    await googleDriveService.ensureFlowtriumRootFolder(verified.orgId);
  } catch (err) {
    // Root folder creation failed; non-fatal, can be retried later
    console.error('[GoogleDrive:callback] root_folder (non-fatal) failed:', err instanceof Error ? err.message : err);
  }

  res.redirect(`${redirectBase}?googleDrive=connected`);
}

export async function status(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;
    await googleDriveService.checkConnection(orgId);
    const integration = await googleDriveService.getIntegration(orgId);

    if (!integration) {
      sendSuccess(res, { connected: false, status: null, provider: null }, 'No Google Drive integration');
      return;
    }

    // Connected without the Drive permission: uploads would fail, so it needs reconnecting.
    if (integration.status === IntegrationStatus.CONNECTED && googleDriveService.missingScopes(integration.scopes).length > 0) {
      sendSuccess(res, {
        connected: false,
        status: IntegrationStatus.ERROR,
        reason: 'MISSING_PERMISSIONS',
        provider: integration.provider,
        displayName: integration.displayName,
        driveType: integration.driveType,
      }, 'Google Drive permission missing');
      return;
    }

    sendSuccess(res, {
      connected: integration.status === IntegrationStatus.CONNECTED,
      status: integration.status,
      provider: integration.provider,
      displayName: integration.displayName,
      driveType: integration.driveType,
    }, 'Google Drive status fetched');
  } catch (err) {
    next(err);
  }
}

export async function disconnect(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user!.orgId;

    await googleDriveService.disconnectIntegration(orgId);

    sendSuccess(res, null, 'Google Drive disconnected successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'No Google Drive integration found for this organization') {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}
