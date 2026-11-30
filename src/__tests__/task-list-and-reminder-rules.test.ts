// The task list's counts, and when a deadline reminder is due.

import { dateIn, reminderKey, reminderStage, reminderText } from '../services/deadline-reminder-rules';
import { REVISION_KEY, countTasks, finishedLate, type CountedTask } from '../services/task-list-rules';

const TODAY = '2026-11-27';
const status = (id: string, name: string, isCompleted = false, sortOrder = 1) => ({
  id,
  name,
  color: '#000000',
  isCompleted,
  sortOrder,
});
const assigned = status('s-assigned', 'Assigned', false, 2);
const review = status('s-review', 'Under Review', false, 4);
const completed = status('s-done', 'Completed', true, 6);
const task = (id: string, s = assigned, deadline: string | null = null): CountedTask => ({ id, status: s, deadline });

describe('task list counts', () => {
  it('never counts completed work as overdue, however old its deadline', () => {
    const counts = countTasks(
      [task('a', completed, '2020-01-01'), task('b', assigned, '2026-11-26'), task('c', assigned, TODAY)],
      new Set(),
      TODAY,
    );
    expect(counts).toMatchObject({ total: 3, ongoing: 2, completed: 1, overdue: 1 });
  });

  it('counts returned work as Revision Required instead of the status it is stored with', () => {
    const counts = countTasks([task('a'), task('b'), task('c', review)], new Set(['b']), TODAY);
    expect(counts.statuses.map((s) => [s.id, s.count, s.completed])).toEqual([
      ['s-assigned', 1, false],
      ['s-review', 1, false],
      [REVISION_KEY, 1, false],
    ]);
  });

  it('does not treat completed work as awaiting a revision', () => {
    const counts = countTasks([task('a', completed)], new Set(['a']), TODAY);
    expect(counts.statuses).toEqual([
      { id: 's-done', name: 'Completed', color: '#000000', completed: true, count: 1 },
    ]);
  });

  it('keeps the record of work finished after its deadline', () => {
    expect(finishedLate('2026-11-28', TODAY)).toBe(true);
    expect(finishedLate(TODAY, TODAY)).toBe(false);
    expect(finishedLate(TODAY, null)).toBe(false);
  });
});

describe('deadline reminder stages', () => {
  const zone = 'Asia/Kolkata';
  // 20:00 UTC on the 26th is already the 27th in India.
  const now = new Date('2026-11-26T20:00:00Z');

  it("judges the date by the organization's timezone", () => {
    expect(dateIn(zone, now)).toBe('2026-11-27');
    expect(dateIn('America/New_York', now)).toBe('2026-11-26');
    expect(reminderStage('2026-11-27', zone, now)).toBe('DUE_TODAY');
    expect(reminderStage('2026-11-27', 'America/New_York', now)).toBe('DUE_SOON');
  });

  it('covers the day before, the day, and a week overdue, and nothing else', () => {
    expect(reminderStage('2026-11-28', zone, now)).toBe('DUE_SOON');
    expect(reminderStage('2026-11-29', zone, now)).toBeNull();
    expect(reminderStage('2026-11-26', zone, now)).toBe('OVERDUE');
    expect(reminderStage('2026-11-20', zone, now)).toBe('OVERDUE');
    expect(reminderStage('2026-11-19', zone, now)).toBeNull();
  });

  it('words each stage and deadline differently, so each is sent once', () => {
    const messages = [
      reminderText('Brief', '2026-11-28', 'DUE_SOON').message,
      reminderText('Brief', '2026-11-28', 'DUE_TODAY').message,
      reminderText('Brief', '2026-11-28', 'OVERDUE').message,
      reminderText('Brief', '2026-11-29', 'DUE_SOON').message,
    ];
    expect(new Set(messages).size).toBe(4);
    // A renamed task does not remind again: the key read from the message does not depend on the title.
    expect(reminderKey(reminderText('Renamed', '2026-11-28', 'DUE_SOON').message)).toBe(reminderKey(messages[0]));
    expect(new Set(messages.map(reminderKey)).size).toBe(4);
    // A reminder stored in the earlier wording counts as the same one.
    expect(reminderKey('Deadline 2026-11-28: due within 24 hours')).toBe(reminderKey(messages[0]));
  });
});
