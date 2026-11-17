import { attendanceRange, attendanceTotals } from '../utils/attendance';

const date = (time: string) => new Date(`2026-11-17T${time}:00Z`);

describe('attendance duration accounting', () => {
  it('subtracts open breaks only through the calculation time', () => {
    expect(attendanceTotals({ startedAt: date('09:00'), endedAt: null }, [
      { startedAt: date('10:00'), endedAt: date('10:15') },
      { startedAt: date('11:00'), endedAt: null },
    ], date('11:30'))).toEqual({ elapsedSeconds: 9000, breakSeconds: 2700, workedSeconds: 6300 });
  });

  it('clips overnight sessions and breaks to the requested reporting window', () => {
    expect(attendanceTotals({ startedAt: new Date('2026-11-16T22:00:00Z'), endedAt: date('06:00') }, [
      { startedAt: new Date('2026-11-16T23:45:00Z'), endedAt: date('00:15') },
    ], date('12:00'), { from: date('00:00'), to: date('04:00') })).toEqual({ elapsedSeconds: 14400, breakSeconds: 900, workedSeconds: 13500 });
  });

  it('merges overlapping breaks and ignores intervals outside the session', () => {
    expect(attendanceTotals({ startedAt: date('09:00'), endedAt: date('10:00') }, [
      { startedAt: date('08:00'), endedAt: date('09:15') },
      { startedAt: date('09:10'), endedAt: date('09:30') },
      { startedAt: date('11:00'), endedAt: date('12:00') },
    ], date('12:00'))).toEqual({ elapsedSeconds: 3600, breakSeconds: 1800, workedSeconds: 1800 });
  });

  it('returns zero outside the requested range', () => {
    expect(attendanceTotals({ startedAt: date('09:00'), endedAt: date('10:00') }, [], date('12:00'), { from: date('11:00'), to: date('12:00') }).workedSeconds).toBe(0);
  });
});

describe('attendance date filters', () => {
  it('defaults to the preceding 30 days', () => {
    const now = new Date('2026-11-17T12:00:00Z');
    const range = attendanceRange(undefined, undefined, now);
    expect(range.to).toEqual(now);
    expect(range.to.getTime() - range.from.getTime()).toBe(30 * 86400000);
  });
  it('accepts timezone offsets and an exclusive end', () => {
    expect(attendanceRange('2026-11-17T00:00:00+05:30', '2026-11-18T00:00:00+05:30').from.toISOString()).toBe('2026-11-16T18:30:00.000Z');
  });
  it.each([
    ['2026-02-30', '2026-03-02'], ['2026-02-30T09:00:00Z', '2026-03-02'], ['not-a-date', '2026-11-18'], ['2026-11-17', '2026-11-17'],
    ['2026-11-18', '2026-11-17'], ['2024-01-01', '2026-01-01'], ['2026-11-17T09:00:00', '2026-11-18'],
  ])('rejects invalid or unbounded dates: %s to %s', (from, to) => {
    expect(() => attendanceRange(from, to)).toThrow();
  });
});
