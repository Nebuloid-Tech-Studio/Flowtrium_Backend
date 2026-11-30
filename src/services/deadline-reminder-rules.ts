/**
 * When a deadline reminder is due. Deadlines are plain dates, judged against the organization's own date: "due soon" is
 * the day before (the deadline day starts within 24 hours), then the day itself, then overdue. Each is sent once for a
 * given deadline, so moving the deadline starts the sequence again. Pure, so the rules are testable.
 */
import { formatDay, parseDay } from './notification-messages';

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

/** Identifies one reminder of one deadline, whatever the task or its parent is called. */
export const reminderKeyFor = (deadline: string, stage: ReminderStage): string => `${stage}|${deadline.slice(0, 10)}`;

/**
 * The key of a stored reminder, read from its message in the current or the earlier wording, so that rewording does not
 * send a reminder a second time. Both patterns are anchored where no task name can follow.
 */
export function reminderKey(message: string | null | undefined): string | null {
  const text = message ?? '';
  const earlier = /^Deadline (\d{4}-\d{2}-\d{2}): (due within 24 hours|due today|overdue)$/.exec(text);
  if (earlier) {
    const stage = { 'due within 24 hours': 'DUE_SOON', 'due today': 'DUE_TODAY', overdue: 'OVERDUE' }[earlier[2]];
    return reminderKeyFor(earlier[1], stage as ReminderStage);
  }
  const patterns: Array<[RegExp, ReminderStage]> = [
    [/ is due tomorrow, (\d{1,2} [A-Z][a-z]+ \d{4})\.$/, 'DUE_SOON'],
    [/ is due today, (\d{1,2} [A-Z][a-z]+ \d{4})\.$/, 'DUE_TODAY'],
    [/ is overdue\. It was due on (\d{1,2} [A-Z][a-z]+ \d{4})\.$/, 'OVERDUE'],
  ];
  for (const [pattern, stage] of patterns) {
    const match = pattern.exec(text);
    const day = match ? parseDay(match[1]) : null;
    if (day) return reminderKeyFor(day, stage);
  }
  return null;
}

/** The wording. Names are cut short so the end of the message, which carries the key, is never cut off. */
export function reminderText(
  title: string,
  deadline: string,
  stage: ReminderStage,
  context: { subtask?: boolean; parent?: string | null } = {},
): { title: string; message: string } {
  const noun = context.subtask ? 'subtask' : 'task';
  const Noun = context.subtask ? 'Subtask' : 'Task';
  const short = (name: string) => {
    const characters = Array.from(name.replace(/\s+/g, ' ').trim());
    return characters.length > 120 ? `${characters.slice(0, 119).join('')}…` : characters.join('');
  };
  const under = context.parent ? ` under "${short(context.parent)}"` : '';
  const what = `Your ${noun} "${short(title)}"${under}`;
  const day = formatDay(deadline) ?? deadline.slice(0, 10);
  const wording = {
    DUE_SOON: { title: `${Noun} Due Tomorrow`, message: `${what} is due tomorrow, ${day}.` },
    DUE_TODAY: { title: `${Noun} Due Today`, message: `${what} is due today, ${day}.` },
    OVERDUE: { title: `${Noun} Overdue`, message: `${what} is overdue. It was due on ${day}.` },
  }[stage];
  return wording;
}
