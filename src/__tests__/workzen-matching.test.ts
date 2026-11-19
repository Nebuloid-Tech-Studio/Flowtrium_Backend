import { suggestMatches, FlowtriumPerson, WorkzenPerson } from '../services/workzen-matching';

const ft = (userId: number, email: string | null, emailVerified = true): FlowtriumPerson => ({
  userId,
  email,
  emailVerified,
});
const wz = (workzenEmployeeId: string, email: string | null, emailVerified = true): WorkzenPerson => ({
  workzenEmployeeId,
  email,
  emailVerified,
});

describe('workzen employee matching', () => {
  it('suggests a match when both verified emails are identical', () => {
    const [result] = suggestMatches([ft(1, 'employee@example.com')], [wz('E-1', 'employee@example.com')]);
    expect(result).toEqual({ userId: 1, workzenEmployeeId: 'E-1', status: 'SUGGESTED', method: 'VERIFIED_EMAIL' });
  });

  it('ignores case and surrounding spaces', () => {
    const [result] = suggestMatches([ft(1, '  Employee@Example.com ')], [wz('E-1', 'employee@example.COM')]);
    expect(result.status).toBe('SUGGESTED');
  });

  it('never suggests from an unverified Flowtrium email', () => {
    const [result] = suggestMatches([ft(1, 'a@example.com', false)], [wz('E-1', 'a@example.com')]);
    expect(result).toMatchObject({ workzenEmployeeId: null, status: 'NEEDS_REVIEW' });
  });

  it('never suggests from an unverified WorkZen email', () => {
    const [result] = suggestMatches([ft(1, 'a@example.com')], [wz('E-1', 'a@example.com', false)]);
    expect(result).toMatchObject({ workzenEmployeeId: null, status: 'NEEDS_REVIEW' });
  });

  it('marks a missing email as needing review', () => {
    const [result] = suggestMatches([ft(1, null)], [wz('E-1', 'a@example.com')]);
    expect(result.status).toBe('NEEDS_REVIEW');
  });

  it('reports UNMATCHED when no WorkZen employee has that address', () => {
    const [result] = suggestMatches([ft(1, 'a@example.com')], [wz('E-1', 'someone-else@example.com')]);
    expect(result).toMatchObject({ workzenEmployeeId: null, status: 'UNMATCHED' });
  });

  it('marks ambiguous WorkZen matches for review instead of picking one', () => {
    const [result] = suggestMatches(
      [ft(1, 'a@example.com')],
      [wz('E-1', 'a@example.com'), wz('E-2', 'A@example.com')],
    );
    expect(result).toMatchObject({ workzenEmployeeId: null, status: 'NEEDS_REVIEW' });
  });

  it('marks two Flowtrium accounts sharing one email as needing review', () => {
    const results = suggestMatches(
      [ft(1, 'shared@example.com'), ft(2, 'shared@example.com')],
      [wz('E-1', 'shared@example.com')],
    );
    expect(results.map((r) => r.status)).toEqual(['NEEDS_REVIEW', 'NEEDS_REVIEW']);
  });

  it('does not suggest when the only WorkZen record with that email is unverified', () => {
    const [result] = suggestMatches(
      [ft(1, 'a@example.com')],
      [wz('E-1', 'a@example.com', false)],
    );
    expect(result.status).toBe('NEEDS_REVIEW');
  });
});
