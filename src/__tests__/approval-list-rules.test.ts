import {
  RECENT_DAYS,
  containsPattern,
  dateIn,
  orderClause,
  recentSince,
  usableTimezone,
} from '../services/approval-list-rules';

describe('approval list dates', () => {
  // 20:00 UTC on 30 November is already 1 December in Kolkata and still 30 November in Los Angeles.
  const instant = new Date('2026-11-30T20:00:00Z');

  it('reads the calendar date in the organization timezone', () => {
    expect(dateIn('Asia/Kolkata', instant)).toBe('2026-12-01');
    expect(dateIn('America/Los_Angeles', instant)).toBe('2026-11-30');
    expect(dateIn('UTC', instant)).toBe('2026-11-30');
  });

  it('falls back to the default for a timezone that does not exist', () => {
    expect(usableTimezone('Europe/Berlin')).toBe('Europe/Berlin');
    for (const bad of [null, undefined, '', 'Nowhere/Special']) {
      expect(usableTimezone(bad)).toBe('Asia/Kolkata');
    }
  });

  it('counts seven calendar days, today included, across months and years', () => {
    expect(RECENT_DAYS).toBe(7);
    expect(recentSince('2026-11-30')).toBe('2026-11-24');
    expect(recentSince('2026-12-03')).toBe('2026-11-27');
    expect(recentSince('2027-01-04')).toBe('2026-12-29');
    expect(recentSince('2028-03-01')).toBe('2028-02-24');
  });
});

describe('approval list search and order', () => {
  it('treats pattern characters as themselves', () => {
    expect(containsPattern('logo')).toBe('%logo%');
    expect(containsPattern('100%_done')).toBe('%100\\%\\_done%');
    expect(containsPattern('a\\b')).toBe('%a\\\\b%');
  });

  it('always ends the order on the id, so rows never swap between pages', () => {
    for (const sort of ['NEWEST', 'OLDEST', 'URGENCY'] as const) {
      expect(orderClause(sort).endsWith('"id" ASC')).toBe(true);
    }
    expect(orderClause('URGENCY')).toContain('"deadline" ASC NULLS LAST');
  });
});
