import {
  combinedTotal,
  countObligations,
  distinctObligations,
  obligationKey,
  orderObligations,
  timingOf,
  urgencyRank,
  type Obligation,
} from '../services/approval-obligation-rules';

const TODAY = '2026-11-30';
const task = (id: string, deadline: string | null = null): Obligation => ({ kind: 'TASK', id, taskId: id, deadline });
const design = (id: string, taskId: string, deadline: string | null = null): Obligation => ({
  kind: 'DESIGN',
  id,
  taskId,
  deadline,
});

describe('a deadline against today', () => {
  it('is overdue before today, due today on today, and later after it', () => {
    expect(timingOf('2026-11-29', TODAY)).toBe('OVERDUE');
    expect(timingOf('2026-11-30', TODAY)).toBe('DUE_TODAY');
    expect(timingOf('2026-12-01', TODAY)).toBe('LATER');
  });

  it('is never urgent without a deadline', () => {
    expect(timingOf(null, TODAY)).toBe('NONE');
    expect(timingOf(undefined, TODAY)).toBe('NONE');
  });

  it('reads a deadline written with a time as its calendar day', () => {
    expect(timingOf('2026-11-30T00:00:00.000Z', TODAY)).toBe('DUE_TODAY');
  });
});

describe('an obligation is identified by its kind and its record', () => {
  it('keeps a task review and a design approval for the same task apart', () => {
    expect(obligationKey(task('t1'))).not.toBe(obligationKey(design('t1', 't1')));
  });

  it('counts an obligation once however many times it is listed', () => {
    const listed = [task('t1'), task('t1'), design('d1', 't1'), design('d1', 't1')];
    expect(distinctObligations(listed)).toHaveLength(2);
    expect(countObligations(listed, TODAY).total).toBe(2);
  });
});

describe('counts', () => {
  it('splits overdue and due-today items, and leaves later and undated items in the total only', () => {
    const items = [task('a', '2026-11-29'), task('b', '2026-11-30'), task('c', '2026-12-05'), task('d')];
    expect(countObligations(items, TODAY)).toEqual({ total: 4, overdue: 1, dueToday: 1 });
  });

  it('is zero for nothing to decide', () => {
    expect(countObligations([], TODAY)).toEqual({ total: 0, overdue: 0, dueToday: 0 });
    expect(combinedTotal([], [])).toBe(0);
  });

  it('gives the combined number of distinct task reviews and design approvals', () => {
    expect(combinedTotal([task('t1'), task('t2')], [design('d1', 't2')])).toBe(3);
    expect(combinedTotal([task('t1')], [design('d1', 't1'), design('d1', 't1')])).toBe(2);
  });
});

describe('urgency order', () => {
  it('puts overdue first, then due today, then later, then undated, oldest deadline first within a group', () => {
    const deadlines = ['2026-12-05', null, '2026-11-30', '2026-11-20', '2026-11-25'];
    const sorted = [...deadlines].sort((a, b) => {
      const [ga, da] = urgencyRank(a, TODAY);
      const [gb, db] = urgencyRank(b, TODAY);
      return ga - gb || da.localeCompare(db);
    });
    expect(sorted).toEqual(['2026-11-20', '2026-11-25', '2026-11-30', '2026-12-05', null]);
  });
});

describe('ordering the obligations a viewer sees first', () => {
  const design = (id: string, taskId: string, deadline: string | null = null): Obligation => ({
    kind: 'DESIGN',
    id,
    taskId,
    deadline,
  });

  it('puts overdue first, then due today, then later, then undated', () => {
    const ordered = orderObligations(
      [
        task('undated', null),
        task('later', '2026-12-05'),
        task('today', TODAY),
        task('overdue', '2026-11-20'),
      ],
      TODAY,
    );
    expect(ordered.map((o) => o.id)).toEqual(['overdue', 'today', 'later', 'undated']);
  });

  it('keeps a task review and a design approval on the same task as two obligations, in a fixed order', () => {
    const ordered = orderObligations(
      [design('d1', 'shared', TODAY), task('shared', TODAY)],
      TODAY,
    );
    expect(ordered.map((o) => obligationKey(o))).toEqual(['TASK:shared', 'DESIGN:d1']);
  });

  it('breaks ties by record id, the same way every time, whatever the input order', () => {
    const a = orderObligations([task('b', TODAY), task('a', TODAY), task('c', TODAY)], TODAY);
    const b = orderObligations([task('c', TODAY), task('b', TODAY), task('a', TODAY)], TODAY);
    expect(a.map((o) => o.id)).toEqual(['a', 'b', 'c']);
    expect(b.map((o) => o.id)).toEqual(['a', 'b', 'c']);
  });

  it('counts a repeated obligation once, and never invents a deadline for an approval', () => {
    const ordered = orderObligations([task('t1', TODAY), task('t1', TODAY), design('d1', 't1', null)], TODAY);
    expect(ordered.map((o) => obligationKey(o))).toEqual(['TASK:t1', 'DESIGN:d1']);
    expect(ordered[1].deadline).toBeNull();
  });
});
