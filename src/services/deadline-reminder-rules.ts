/**
 * When a deadline reminder is due. Deadlines are plain dates, judged against the organization's own date: "due soon" is
 * the day before (the deadline day starts within 24 hours), then the day itself, then overdue. Each is sent once for a
 * given deadline, so moving the deadline starts the sequence again. Pure, so the rules are testable.
 */
export type ReminderStage = 'DUE_SOON' | 'DUE_TODAY' | 'OVERDUE';

/** A task already this long overdue when first seen is left alone. */
export const OVERDUE_REMINDER_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The calendar date in a timezone as YYYY-MM-DD, the shape a deadline is stored in. */
export function dateIn(timezone: string, at: Date, offsetDays = 0): string {
  const shifted = new Date(at.getTime() + offsetDays * DAY_MS);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(shifted);
  } catch {
    return shifted.toISOString().slice(0, 10);
  }
}

export function reminderStage(deadline: string, timezone: string, now: Date): ReminderStage | null {
  const due = deadline.slice(0, 10);
  const today = dateIn(timezone, now);
  if (due === today) return 'DUE_TODAY';
  if (due === dateIn(timezone, now, 1)) return 'DUE_SOON';
  return due < today && due >= dateIn(timezone, now, -OVERDUE_REMINDER_DAYS) ? 'OVERDUE' : null;
}

/** The wording. The message names the deadline and the stage, and is what keeps a reminder from being sent twice. */
export function reminderText(title: string, deadline: string, stage: ReminderStage): { title: string; message: string } {
  const due = deadline.slice(0, 10);
  const wording = {
    DUE_SOON: { title: `"${title}" is due tomorrow`, message: `Deadline ${due}: due within 24 hours` },
    DUE_TODAY: { title: `"${title}" is due today`, message: `Deadline ${due}: due today` },
    OVERDUE: { title: `"${title}" is overdue`, message: `Deadline ${due}: overdue` },
  }[stage];
  return { title: wording.title.slice(0, 255), message: wording.message };
}
