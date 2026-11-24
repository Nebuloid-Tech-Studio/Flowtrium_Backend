/**
 * Settings for live screens through WorkZen. Read from the backend environment only.
 *
 *   WORKZEN_LIVE_SCREENS_ENABLED            "true" turns the feature on. Anything else, including unset, is OFF.
 *   WORKZEN_LIVE_SCREENS_REVALIDATE_SECONDS How often every open owner link and live session is re-checked against
 *                                           Flowtrium's own state (default 10, allowed 2 to 15).
 *
 * The flag is read on every call, so it follows the process environment. When it is off, the routes answer 404 and the
 * maintenance job withdraws every open link and stops every live session.
 */

export const LIVE_SCREENS_FLAG = 'WORKZEN_LIVE_SCREENS_ENABLED';
export const LIVE_SCREENS_REVALIDATE_ENV = 'WORKZEN_LIVE_SCREENS_REVALIDATE_SECONDS';

/** The OAuth scope WorkZen requires for live screens. It is never added to a connection automatically. */
export const LIVE_SCREENS_SCOPE = 'screens:live';

const DEFAULT_REVALIDATE_SECONDS = 10;
const MIN_REVALIDATE_SECONDS = 2;
/** Hard upper bound. A larger value is clamped, so revocation can never wait longer than this. */
export const MAX_REVALIDATE_SECONDS = 15;

export function isLiveScreensEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[LIVE_SCREENS_FLAG] ?? '').trim().toLowerCase() === 'true';
}

export function liveScreensRevalidateMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number((env[LIVE_SCREENS_REVALIDATE_ENV] ?? '').trim());
  const seconds = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : DEFAULT_REVALIDATE_SECONDS;
  return Math.min(MAX_REVALIDATE_SECONDS, Math.max(MIN_REVALIDATE_SECONDS, seconds)) * 1000;
}
