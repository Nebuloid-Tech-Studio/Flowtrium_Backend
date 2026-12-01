import {
  SUBTASK_AFTER_PARENT,
  dayOf,
  parentDeadlineRefusal,
  sameDay,
  subtaskDeadlineRefusal,
} from '../services/subtask-deadline-rules';

/** The subtask deadline invariant: a subtask is never due after its parent. Plain calendar dates, never UTC. */
describe('a subtask deadline may not be later than its parent deadline', () => {
  const PARENT = '2026-12-10';

  it('allows a subtask due before the parent', () => {
    expect(subtaskDeadlineRefusal('2026-12-08', PARENT)).toBeNull();
  });

  it('allows a subtask due on the same day as the parent', () => {
    expect(subtaskDeadlineRefusal('2026-12-10', PARENT)).toBeNull();
  });

  it('refuses a subtask due after the parent, with the required message', () => {
    expect(subtaskDeadlineRefusal('2026-12-12', PARENT)).toBe(SUBTASK_AFTER_PARENT);
    expect(SUBTASK_AFTER_PARENT).toBe('Subtask deadline cannot be later than the parent task deadline.');
  });

  it('does not check when either side has no deadline', () => {
    expect(subtaskDeadlineRefusal('2026-12-20', null)).toBeNull();
    expect(subtaskDeadlineRefusal(null, PARENT)).toBeNull();
    expect(subtaskDeadlineRefusal(undefined, undefined)).toBeNull();
  });

  it('compares calendar days, so a stored timestamp on the parent day is not treated as later', () => {
    expect(subtaskDeadlineRefusal('2026-12-10', '2026-12-10T00:00:00.000Z')).toBeNull();
    expect(subtaskDeadlineRefusal('2026-12-11', '2026-12-10T23:59:59.999Z')).toBe(SUBTASK_AFTER_PARENT);
  });

  it('reads a Date as its UTC calendar day, consistently with the stored date-only value', () => {
    expect(dayOf(new Date('2026-12-10T00:00:00.000Z'))).toBe('2026-12-10');
    expect(sameDay(new Date('2026-12-10T00:00:00.000Z'), '2026-12-10')).toBe(true);
  });
});

describe('a parent deadline may not move before one of its subtasks', () => {
  const subs = [
    { title: 'Brief', deadline: '2026-12-08' },
    { title: 'Print', deadline: '2026-12-12' },
    { title: 'Review', deadline: '2026-12-09' },
  ];

  it('allows a parent deadline that still covers every subtask, including on the same day', () => {
    expect(parentDeadlineRefusal('2026-12-12', subs)).toBeNull();
    expect(parentDeadlineRefusal('2026-12-20', subs)).toBeNull();
  });

  it('refuses a parent deadline before a subtask, and names the earliest conflicting subtask', () => {
    const refusal = parentDeadlineRefusal('2026-12-10', subs);
    expect(refusal).toContain('"Print", which is due 2026-12-12');
    expect(refusal).not.toContain('more)');
    expect(refusal).toContain('Move that subtask deadline first.');
  });

  it('counts the other conflicts it does not name', () => {
    expect(parentDeadlineRefusal('2026-12-07', subs)).toContain('"Brief", which is due 2026-12-08 (and 2 more)');
  });

  it('does not check a parent with no deadline, or subtasks with no deadline', () => {
    expect(parentDeadlineRefusal(null, subs)).toBeNull();
    expect(parentDeadlineRefusal('2026-12-01', [{ title: 'Open', deadline: null }])).toBeNull();
  });

  it('orders conflicts deterministically, earliest deadline then title', () => {
    const tied = [
      { title: 'Zeta', deadline: '2026-12-14' },
      { title: 'Alpha', deadline: '2026-12-14' },
    ];
    expect(parentDeadlineRefusal('2026-12-10', tied)).toContain('"Alpha"');
  });
});
