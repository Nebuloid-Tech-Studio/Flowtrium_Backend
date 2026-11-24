import crypto from 'crypto';
import type { WorkzenOAuthConfig } from '../config/workzen.config';

/** Random, unguessable state value sent to WorkZen. Only its SHA-256 hash is stored. */
export function createOAuthState(): { state: string; stateHash: string } {
  const state = crypto.randomBytes(32).toString('base64url');
  return { state, stateHash: hashOAuthState(state) };
}

export function hashOAuthState(state: string): string {
  return crypto.createHash('sha256').update(state, 'utf8').digest('hex');
}

/** PKCE (RFC 7636) S256 pair. The verifier is encrypted at rest and never leaves the backend. */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: pkceChallengeFor(verifier) };
}

export function pkceChallengeFor(verifier: string): string {
  return crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/**
 * WorkZen requires external_organization_id on the authorisation request. It is the Flowtrium
 * organization this authorisation is for, and WorkZen echoes it back on the token response.
 */
export function buildAuthorizeUrl(
  config: WorkzenOAuthConfig,
  state: string,
  codeChallenge: string,
  externalOrganizationId: string,
  scopeOverride?: string,
): string {
  const url = new URL(config.authorizeUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.callbackUrl);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('external_organization_id', externalOrganizationId);
  const scopes = scopeOverride ?? config.scopes;
  if (scopes) url.searchParams.set('scope', scopes);
  return url.toString();
}
