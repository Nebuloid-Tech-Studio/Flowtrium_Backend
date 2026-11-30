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
  const day = new Date(`${today}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - (RECENT_DAYS - 1));
  return day.toISOString().slice(0, 10);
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
