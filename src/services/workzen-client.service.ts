/**
 * Server-to-server calls from Flowtrium to the Workzen API. Workzen runs the request and returns the
 * result; it never stores Flowtrium users or data. Flowtrium saves what it needs in its own database.
 *
 * Configuration (Flowtrium backend .env only, never in the browser or in git):
 *   WORKZEN_API_URL=https://api.workzen.cloud
 *   WORKZEN_INTERNAL_API_KEY=<secret shared with Workzen>
 */

const DEFAULT_BASE_URL = 'https://api.workzen.cloud';
const DEFAULT_TIMEOUT_MS = 10_000;

export class WorkzenError extends Error {
  constructor(
    message: string,
    public readonly status: number | null,
    public readonly body: unknown,
  ) {
    super(message);
    this.name = 'WorkzenError';
  }
}

function workzenConfig(): { baseUrl: string; key: string } {
  const key = process.env.WORKZEN_INTERNAL_API_KEY;
  if (!key) {
    throw new WorkzenError('WORKZEN_INTERNAL_API_KEY is not set', null, null);
  }
  const baseUrl = (process.env.WORKZEN_API_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  return { baseUrl, key };
}

/** POST to an internal Workzen route. Times out after 10 seconds unless told otherwise. */
export async function workzenInternalPost<T = unknown>(
  path: string,
  body: unknown,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const { baseUrl, key } = workzenConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-api-key': key,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      throw new WorkzenError(`Workzen returned ${res.status}`, res.status, json);
    }
    return json as T;
  } catch (err) {
    if (err instanceof WorkzenError) throw err;
    const aborted = err instanceof Error && err.name === 'AbortError';
    throw new WorkzenError(aborted ? 'Workzen timed out' : 'Could not reach Workzen', null, null);
  } finally {
    clearTimeout(timer);
  }
}

/** The Flowtrium user making the request, as Workzen needs to know them. Never a Workzen login. */
export function flowtriumCaller(user: { userId: number; email?: string | null; orgId: string }) {
  return {
    source: 'flowtrium',
    externalUserId: user.userId,
    organizationId: user.orgId,
    email: user.email ?? null,
  };
}
