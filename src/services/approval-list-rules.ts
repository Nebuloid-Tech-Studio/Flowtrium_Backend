/** The Approvals list's dates, choices and search text. Pure, so the rules are testable. */

export const APPROVAL_VIEWS = ['ALL', 'MY_REVIEWS', 'MY_SUBMISSIONS'] as const;
export type ApprovalView = (typeof APPROVAL_VIEWS)[number];

export const APPROVAL_CARDS = ['AWAITING_MY_REVIEW', 'DUE_TODAY', 'OVERDUE', 'RECENTLY_APPROVED'] as const;
export type ApprovalCard = (typeof APPROVAL_CARDS)[number];

export const APPROVAL_SORTS = ['NEWEST', 'OLDEST', 'URGENCY'] as const;
export type ApprovalSort = (typeof APPROVAL_SORTS)[number];

/** "Recently approved" covers this many calendar days, today included. */
export const RECENT_DAYS = 7;

const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/** The organization's timezone if it names a real one, otherwise the default. */
export function usableTimezone(timezone: string | null | undefined): string {
  if (!timezone) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    return timezone;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/** The calendar date of an instant in a timezone, as YYYY-MM-DD. */
export function dateIn(timezone: string, instant: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** The first date "recently approved" includes, given today's date. */
export function recentSince(today: string): string {
  return shiftDay(today, -(RECENT_DAYS - 1));
}

/** A calendar date (YYYY-MM-DD) moved by a number of days. Calendar arithmetic only: no timezone is involved. */
export function shiftDay(day: string, days: number): string {
  const moved = new Date(`${day}T00:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

/**
 * How far a timezone's clock is ahead of UTC at an instant, in milliseconds. Read from the JavaScript timezone data, so
 * it covers every name the runtime accepts, whatever aliases the database knows.
 */
export function zoneOffsetMs(timezone: string, instant: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wallClock = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  const whole = instant.getTime() - instant.getUTCMilliseconds();
  return wallClock - whole;
}

/**
 * The instant at which a calendar day begins in a timezone: its midnight on the clock there, which is the first moment of
 * that day. It is found by correcting an estimate once, so that days containing a daylight-saving change still resolve.
 */
export function startOfDayIn(timezone: string, day: string): Date {
  const [year, month, dayOfMonth] = day.split('-').map(Number);
  const wallClock = Date.UTC(year, month - 1, dayOfMonth);
  const firstGuess = wallClock - zoneOffsetMs(timezone, new Date(wallClock));
  const corrected = wallClock - zoneOffsetMs(timezone, new Date(firstGuess));
  return new Date(corrected);
}

/**
 * A run of whole calendar days in a timezone, as a half-open range of UTC instants: from the start of `first` up to, but
 * not including, the start of the day after `last`. Both ends are ISO strings for the database, which compares them as
 * instants and needs no timezone name.
 */
export function dayWindow(timezone: string, first: string, last: string): { start: string; end: string } {
  return {
    start: startOfDayIn(timezone, first).toISOString(),
    end: startOfDayIn(timezone, shiftDay(last, 1)).toISOString(),
  };
}

/** Search text as a "contains" pattern in which %, _ and \ mean themselves. */
export function containsPattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

const ORDER: Record<ApprovalSort, string[]> = {
  NEWEST: ['"submittedOn" DESC'],
  OLDEST: ['"submittedOn" ASC'],
  // What waits on this person first, then by the task's deadline, longest waiting first.
  URGENCY: ['"actionable" DESC', '"deadline" ASC NULLS LAST', '"submittedOn" ASC'],
};

/** Every order ends on the design's id, so rows never swap between pages. */
export function orderClause(sort: ApprovalSort): string {
  return [...ORDER[sort], '"id" ASC'].join(', ');
}
