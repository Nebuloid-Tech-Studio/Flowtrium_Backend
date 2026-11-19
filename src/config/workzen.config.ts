/**
 * WorkZen OAuth and API configuration. Read from the backend .env only, never sent to the browser.
 *
 * Non-secret: WORKZEN_API_BASE_URL (ends in /api/v1), WORKZEN_AUTHORIZE_URL, WORKZEN_TOKEN_URL,
 *             WORKZEN_CLIENT_ID, WORKZEN_CALLBACK_URL, WORKZEN_OAUTH_SCOPES (optional, space-separated),
 *             WORKZEN_WEBHOOK_PUBLIC_URL (optional; public https origin WorkZen can deliver to)
 * Secret:     WORKZEN_CLIENT_SECRET, WORKZEN_ENCRYPTION_KEY (64 hex chars)
 *
 * Webhook signing secrets are issued per subscription by WorkZen and stored encrypted per connection,
 * so no webhook secret is configured here.
 *
 * Note: WORKZEN_API_URL and WORKZEN_INTERNAL_API_KEY belong to the older internal client
 * (services/workzen-client.service.ts) and are deliberately separate from these.
 */

export interface WorkzenOAuthConfig {
  apiBaseUrl: string;
  authorizeUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  scopes: string;
  /** Public origin for webhook delivery, or null. WorkZen refuses localhost and private hosts. */
  webhookPublicUrl: string | null;
}

export class WorkzenNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkzenNotConfiguredError';
  }
}

const REQUIRED_VARIABLES = [
  'WORKZEN_API_BASE_URL',
  'WORKZEN_AUTHORIZE_URL',
  'WORKZEN_TOKEN_URL',
  'WORKZEN_CLIENT_ID',
  'WORKZEN_CLIENT_SECRET',
  'WORKZEN_CALLBACK_URL',
  'WORKZEN_ENCRYPTION_KEY',
] as const;

function readEnv(name: string): string {
  return (process.env[name] ?? '').trim();
}

function requireAbsoluteUrl(name: string): string {
  const value = readEnv(name);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new WorkzenNotConfiguredError(`${name} must be an absolute URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new WorkzenNotConfiguredError(`${name} must use https`);
  }
  return value;
}

/** Throws WorkzenNotConfiguredError naming the missing variables. Never includes a value. */
export function getWorkzenOAuthConfig(): WorkzenOAuthConfig {
  const missing = REQUIRED_VARIABLES.filter((name) => !readEnv(name));
  if (missing.length > 0) {
    throw new WorkzenNotConfiguredError(`WorkZen integration is not configured (missing ${missing.join(', ')})`);
  }
  return {
    apiBaseUrl: requireAbsoluteUrl('WORKZEN_API_BASE_URL').replace(/\/+$/, ''),
    authorizeUrl: requireAbsoluteUrl('WORKZEN_AUTHORIZE_URL'),
    tokenUrl: requireAbsoluteUrl('WORKZEN_TOKEN_URL'),
    clientId: readEnv('WORKZEN_CLIENT_ID'),
    clientSecret: readEnv('WORKZEN_CLIENT_SECRET'),
    callbackUrl: requireAbsoluteUrl('WORKZEN_CALLBACK_URL'),
    scopes: readEnv('WORKZEN_OAUTH_SCOPES'),
    webhookPublicUrl: readEnv('WORKZEN_WEBHOOK_PUBLIC_URL') ? requireAbsoluteUrl('WORKZEN_WEBHOOK_PUBLIC_URL').replace(/\/+$/, '') : null,
  };
}

export function isWorkzenOAuthConfigured(): boolean {
  try {
    getWorkzenOAuthConfig();
    return true;
  } catch {
    return false;
  }
}
