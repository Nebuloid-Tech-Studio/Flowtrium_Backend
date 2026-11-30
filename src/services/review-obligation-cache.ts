/**
 * A short-lived store for what one viewer was told about their review obligations. It only remembers answers. Nothing here
 * decides anything: decision endpoints check permissions and eligibility on every request and never read this store.
 *
 * Bounds and isolation:
 * - Entries are keyed by organization, viewer and role, so one viewer never sees another's answer or another
 *   organization's.
 * - An entry lives for OBLIGATION_CACHE_MS. Expired entries are swept whenever the store is written to.
 * - At most OBLIGATION_CACHE_MAX_ENTRIES entries are kept; the oldest is dropped first when the store is full.
 * - A failed load is never kept.
 *
 * Invalidation: `invalidateOrganization` drops every entry of one organization. It is called after each successful write
 * in that organization (see the review-cache middleware), so a change shows at once for writes that go through the API.
 * Changes made outside the API are visible after at most OBLIGATION_CACHE_MS.
 */
export const OBLIGATION_CACHE_MS = 15_000;
export const OBLIGATION_CACHE_MAX_ENTRIES = 500;

interface Entry {
  at: number;
  value: Promise<unknown>;
}

const entries = new Map<string, Entry>();

const keyOf = (organizationId: string, userId: number, role: string) => `${organizationId}:${userId}:${role}`;

function sweepExpired(now: number): void {
  for (const [key, entry] of entries) {
    if (now - entry.at >= OBLIGATION_CACHE_MS) entries.delete(key);
  }
}

/** The stored answer for this viewer, or a fresh one from `load`, which is then kept for a short time. */
export function getCachedObligations<T>(
  organizationId: string,
  userId: number,
  role: string,
  load: () => Promise<T>,
): Promise<T> {
  const now = Date.now();
  const key = keyOf(organizationId, userId, role);
  const hit = entries.get(key);
  if (hit && now - hit.at < OBLIGATION_CACHE_MS) return hit.value as Promise<T>;

  // Every write clears what has expired, so memory follows the viewers who are still active.
  sweepExpired(now);
  if (entries.size >= OBLIGATION_CACHE_MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }

  const value = load();
  entries.set(key, { at: now, value });
  // A failed answer is never kept, so the next request asks again.
  value.catch(() => {
    if (entries.get(key)?.value === value) entries.delete(key);
  });
  return value;
}

/** Drops every stored answer of one organization. */
export function invalidateOrganization(organizationId: string): void {
  const prefix = `${organizationId}:`;
  for (const key of [...entries.keys()]) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
}

/** For tests and diagnostics: how many answers are stored. */
export function storedObligationAnswers(): number {
  return entries.size;
}
