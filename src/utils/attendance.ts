/** Attendance totals use interval intersections, including overnight sessions and open breaks. */
export interface AttendanceInterval { startedAt: Date; endedAt: Date | null }

export class AttendanceError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

export function attendanceTotals(session: AttendanceInterval, breaks: AttendanceInterval[], now: Date, range?: { from: Date; to: Date }) {
  const start = Math.max(session.startedAt.getTime(), range?.from.getTime() ?? -Infinity);
  const end = Math.min((session.endedAt ?? now).getTime(), now.getTime(), range?.to.getTime() ?? Infinity);
  const elapsedMs = Math.max(0, end - start);
  // Merge break intervals so overlapping data can never be subtracted twice.
  const intervals = breaks.map((b) => [Math.max(start, b.startedAt.getTime()), Math.min(end, (b.endedAt ?? now).getTime())])
    .filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  let breakMs = 0;
  let lastEnd = start;
  for (const [a, b] of intervals) {
    breakMs += Math.max(0, b - Math.max(a, lastEnd));
    lastEnd = Math.max(lastEnd, b);
  }
  return { elapsedSeconds: Math.floor(elapsedMs / 1000), breakSeconds: Math.floor(breakMs / 1000), workedSeconds: Math.floor((elapsedMs - breakMs) / 1000) };
}

/** Date-only filters are UTC days; timestamps must include a timezone. `to` is exclusive. */
export function attendanceRange(from?: string, to?: string, now = new Date()) {
  const parse = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) {
      throw new AttendanceError('Use a YYYY-MM-DD date or a timestamp with timezone');
    }
    const result = new Date(value);
    const calendarDate = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(result.getTime()) || !Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== value.slice(0, 10)) {
      throw new AttendanceError('Invalid attendance date');
    }
    return result;
  };
  const end = to ? parse(to) : now;
  const start = from ? parse(from) : new Date(end.getTime() - 30 * 86400000);
  if (end <= start || end.getTime() - start.getTime() > 366 * 86400000) {
    throw new AttendanceError('Date range must be positive and at most 366 days');
  }
  return { from: start, to: end };
}
