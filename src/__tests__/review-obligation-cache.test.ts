import {
  OBLIGATION_CACHE_MAX_ENTRIES,
  OBLIGATION_CACHE_MS,
  getCachedObligations,
  invalidateOrganization,
  storedObligationAnswers,
} from '../services/review-obligation-cache';

describe('the review obligation store', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    invalidateOrganization('org-a');
    invalidateOrganization('org-b');
  });
  afterEach(() => jest.useRealTimers());

  it('gives the stored answer while it is fresh, and asks again once it is stale', async () => {
    const load = jest.fn(async () => 'first');
    expect(await getCachedObligations('org-a', 1, 'MANAGER', load)).toBe('first');
    jest.advanceTimersByTime(OBLIGATION_CACHE_MS - 1);
    expect(await getCachedObligations('org-a', 1, 'MANAGER', async () => 'second')).toBe('first');
    jest.advanceTimersByTime(2);
    expect(await getCachedObligations('org-a', 1, 'MANAGER', async () => 'second')).toBe('second');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps viewers, roles and organizations apart', async () => {
    await getCachedObligations('org-a', 1, 'MANAGER', async () => 'a-1-manager');
    expect(await getCachedObligations('org-a', 2, 'MANAGER', async () => 'a-2')).toBe('a-2');
    expect(await getCachedObligations('org-a', 1, 'EMPLOYEE', async () => 'a-1-employee')).toBe('a-1-employee');
    expect(await getCachedObligations('org-b', 1, 'MANAGER', async () => 'b-1')).toBe('b-1');
  });

  it('drops one organization on invalidation and leaves the others', async () => {
    await getCachedObligations('org-a', 1, 'MANAGER', async () => 'a');
    await getCachedObligations('org-b', 1, 'MANAGER', async () => 'b');
    invalidateOrganization('org-a');
    expect(await getCachedObligations('org-a', 1, 'MANAGER', async () => 'a-new')).toBe('a-new');
    expect(await getCachedObligations('org-b', 1, 'MANAGER', async () => 'b-new')).toBe('b');
  });

  it('never keeps a failed answer', async () => {
    await expect(getCachedObligations('org-a', 9, 'OWNER', async () => { throw new Error('down'); })).rejects.toThrow('down');
    await flushMicrotasks();
    expect(await getCachedObligations('org-a', 9, 'OWNER', async () => 'recovered')).toBe('recovered');
  });

  it('removes expired answers as it writes, so memory follows the live viewers', async () => {
    for (let i = 0; i < 20; i++) await getCachedObligations('org-a', i, 'MANAGER', async () => i);
    jest.advanceTimersByTime(OBLIGATION_CACHE_MS + 1);
    await getCachedObligations('org-b', 1, 'MANAGER', async () => 'fresh');
    expect(storedObligationAnswers()).toBe(1);
  });

  it('is never larger than its bound, dropping the oldest answer first', async () => {
    for (let i = 0; i < OBLIGATION_CACHE_MAX_ENTRIES + 25; i++) {
      await getCachedObligations('org-a', i, 'MANAGER', async () => i);
    }
    expect(storedObligationAnswers()).toBeLessThanOrEqual(OBLIGATION_CACHE_MAX_ENTRIES);
    // The newest is still there; the first one was dropped and is asked again.
    expect(await getCachedObligations('org-a', OBLIGATION_CACHE_MAX_ENTRIES + 24, 'MANAGER', async () => 'again')).toBe(
      OBLIGATION_CACHE_MAX_ENTRIES + 24,
    );
    expect(await getCachedObligations('org-a', 0, 'MANAGER', async () => 'again')).toBe('again');
  });
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}
