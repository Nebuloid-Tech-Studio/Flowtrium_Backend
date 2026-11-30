import fs from 'fs';
import path from 'path';
import {
  RECENT_DAYS,
  containsPattern,
  dateIn,
  dayWindow,
  orderClause,
  recentSince,
  shiftDay,
  startOfDayIn,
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

describe('calendar days in the organization timezone become UTC instants', () => {
  it('reads an alias and its canonical name as the same place', () => {
    // Asia/Calcutta is the older name of Asia/Kolkata. Both must start the same day at the same instant.
    expect(startOfDayIn('Asia/Calcutta', '2026-11-24').toISOString()).toBe('2026-11-23T18:30:00.000Z');
    expect(startOfDayIn('Asia/Kolkata', '2026-11-24').toISOString()).toBe('2026-11-23T18:30:00.000Z');
  });

  it('starts a UTC day at midnight UTC', () => {
    expect(startOfDayIn('UTC', '2026-11-24').toISOString()).toBe('2026-11-24T00:00:00.000Z');
  });

  it('follows daylight saving: the day that starts on EST, and the one that starts on EDT', () => {
    // US clocks spring forward on 8 March 2026. Midnight that night is still EST; the next midnight is EDT.
    expect(startOfDayIn('America/New_York', '2026-03-08').toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(startOfDayIn('America/New_York', '2026-03-09').toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });

  it('follows daylight saving in a zone east of UTC, too', () => {
    // Britain moves to BST at 01:00 UTC on 29 March 2026: its day starts an hour earlier in UTC from then on.
    expect(startOfDayIn('Europe/London', '2026-03-29').toISOString()).toBe('2026-03-29T00:00:00.000Z');
    expect(startOfDayIn('Europe/London', '2026-03-30').toISOString()).toBe('2026-03-29T23:00:00.000Z');
  });

  it('gives a seven-day window that starts at the first moment of the first day and ends before the day after the last', () => {
    const window = dayWindow('Asia/Kolkata', '2026-11-24', '2026-11-30');
    expect(window).toEqual({ start: '2026-11-23T18:30:00.000Z', end: '2026-11-30T18:30:00.000Z' });
  });

  it('includes the instant a day begins and excludes the instant the next day begins', () => {
    const { start, end } = dayWindow('Asia/Kolkata', '2026-11-24', '2026-11-30');
    const inside = (instant: string) => {
      const at = new Date(instant).getTime();
      return at >= new Date(start).getTime() && at < new Date(end).getTime();
    };
    expect(inside('2026-11-23T18:29:59.999Z')).toBe(false); // 23:59:59.999 on 23 November, Kolkata
    expect(inside('2026-11-23T18:30:00.000Z')).toBe(true); // 00:00:00 on 24 November, Kolkata
    expect(inside('2026-11-30T18:29:59.999Z')).toBe(true); // 23:59:59.999 on 30 November, Kolkata
    expect(inside('2026-11-30T18:30:00.000Z')).toBe(false); // 00:00:00 on 1 December, Kolkata
  });

  it('keeps the same calendar day in each timezone for the same instant', () => {
    // 20:00 UTC on 30 November is already 1 December in Kolkata, still 30 November in Los Angeles.
    const instant = new Date('2026-11-30T20:00:00Z');
    expect(dateIn('Asia/Calcutta', instant)).toBe('2026-12-01');
    expect(dateIn('America/Los_Angeles', instant)).toBe('2026-11-30');
  });

  it('does a calendar day reliably across a month and a year', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('hands the database only instants, never a timezone name', () => {
    for (const text of [
      dayWindow('Asia/Calcutta', '2026-11-24', '2026-11-30').start,
      dayWindow('Asia/Calcutta', '2026-11-24', '2026-11-30').end,
    ]) {
      expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
  });
});

describe('the approvals list never asks PostgreSQL to resolve a timezone name', () => {
  it('has no timezone conversion in its SQL', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'services', 'approvals.service.ts'), 'utf8');
    expect(source).not.toMatch(/AT TIME ZONE/i);
    expect(source).not.toMatch(/:timezone/);
  });
});
