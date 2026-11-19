import * as adapter from '../services/workzen-api.adapter';
import { withWorkzenAccess } from '../services/workzen-connection.service';
import { getMyWorkzenAttendance } from '../services/workzen-attendance.service';

jest.mock('../services/workzen-connection.service', () => ({
  withWorkzenAccess: jest.fn(async (_orgId: string, call: (token: string) => Promise<unknown>) => call('token')),
}));

jest.mock('../services/workzen-api.adapter', () => ({
  fetchEmployees: jest.fn(),
  fetchAttendanceStatus: jest.fn(),
  fetchAttendanceSessions: jest.fn(),
  fetchAttendanceSummary: jest.fn(),
}));

const query = { from: '2026-11-01', to: '2026-11-18', page: 1, limit: 20, period: 'daily' as const };

const mapped = (externalEmployeeId: string, status = 'ACTIVE') => ({
  data: [{ externalEmployeeId, status }],
  meta: { page: 1, limit: 1, total: 1, totalPages: 1 },
});

describe('getMyWorkzenAttendance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns unmapped and makes no attendance call when WorkZen has no active mapping for the user', async () => {
    (adapter.fetchEmployees as jest.Mock).mockResolvedValue({ data: [], meta: { page: 1, limit: 1, total: 0, totalPages: 0 } });

    const result = await getMyWorkzenAttendance('org-1', 42, query);

    expect(result).toEqual({ mapped: false });
    expect(adapter.fetchAttendanceStatus).not.toHaveBeenCalled();
    expect(adapter.fetchAttendanceSessions).not.toHaveBeenCalled();
    expect(adapter.fetchAttendanceSummary).not.toHaveBeenCalled();
  });

  it('treats a row that is not ACTIVE as unmapped', async () => {
    (adapter.fetchEmployees as jest.Mock).mockResolvedValue(mapped('42', 'PENDING'));

    const result = await getMyWorkzenAttendance('org-1', 42, query);

    expect(result).toEqual({ mapped: false });
    expect(adapter.fetchAttendanceSessions).not.toHaveBeenCalled();
  });

  it('treats a row for a different external id as unmapped', async () => {
    (adapter.fetchEmployees as jest.Mock).mockResolvedValue(mapped('7'));

    const result = await getMyWorkzenAttendance('org-1', 42, query);

    expect(result).toEqual({ mapped: false });
    expect(adapter.fetchAttendanceSessions).not.toHaveBeenCalled();
  });

  it('reads only the authenticated user\'s employee id once the mapping is verified', async () => {
    (adapter.fetchEmployees as jest.Mock).mockResolvedValue(mapped('42'));
    (adapter.fetchAttendanceStatus as jest.Mock).mockResolvedValue({ data: { status: 'OFFLINE', session: null } });
    (adapter.fetchAttendanceSessions as jest.Mock).mockResolvedValue({
      data: [],
      meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
      from: query.from,
      to: query.to,
      timezone: 'Asia/Kolkata',
    });
    (adapter.fetchAttendanceSummary as jest.Mock).mockResolvedValue({ data: { totals: {} } });

    const result = await getMyWorkzenAttendance('org-1', 42, query);

    expect(result.mapped).toBe(true);
    expect(withWorkzenAccess).toHaveBeenCalledWith('org-1', expect.any(Function));
    expect(adapter.fetchEmployees).toHaveBeenCalledWith('token', { page: 1, limit: 1, externalEmployeeId: '42' });
    expect(adapter.fetchAttendanceStatus).toHaveBeenCalledWith('token', '42');
    expect(adapter.fetchAttendanceSessions).toHaveBeenCalledWith('token', expect.objectContaining({ externalEmployeeId: '42' }));
    expect(adapter.fetchAttendanceSummary).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({ externalEmployeeId: '42', period: 'daily' }),
    );
    if (result.mapped) expect(result.timezone).toBe('Asia/Kolkata');
  });
});
