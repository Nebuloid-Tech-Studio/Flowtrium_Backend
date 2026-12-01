import {
  REOPEN_NOT_APPROVED,
  REOPEN_REASON_REQUIRED,
  REOPEN_STALE,
  REOPEN_TASK_COMPLETED,
  REOPEN_TARGET_INVALID,
  REVISION_NOT_REJECTED,
  isReopenTarget,
  reopenRefusal,
  revisionSourceRefusal,
} from '../services/design-reopen-rules';

const approvedLatest = {
  deliverableStatus: 'APPROVED',
  versionStatus: 'APPROVED',
  expectedStatus: 'APPROVED',
  target: 'CHANGES_REQUESTED',
  reason: 'The logo is too small',
  isLatest: true,
  taskCompleted: false,
};

describe('changing an approved design', () => {
  it('allows reopening an approved latest version to each target, with a reason', () => {
    for (const target of ['PENDING_APPROVAL', 'CHANGES_REQUESTED', 'REJECTED']) {
      expect(reopenRefusal({ ...approvedLatest, target })).toBeNull();
    }
  });

  it('requires a meaningful reason', () => {
    expect(reopenRefusal({ ...approvedLatest, reason: '   ' })).toBe(REOPEN_REASON_REQUIRED);
    expect(reopenRefusal({ ...approvedLatest, reason: 'ok' })).toBe(REOPEN_REASON_REQUIRED);
  });

  it('refuses an unknown target', () => {
    expect(isReopenTarget('APPROVED')).toBe(false);
    expect(reopenRefusal({ ...approvedLatest, target: 'APPROVED' })).toBe(REOPEN_TARGET_INVALID);
  });

  it('refuses a design that is not approved, and an older version', () => {
    expect(reopenRefusal({ ...approvedLatest, deliverableStatus: 'PENDING_APPROVAL' })).toBe(REOPEN_NOT_APPROVED);
    expect(reopenRefusal({ ...approvedLatest, versionStatus: 'REJECTED' })).toBe(REOPEN_NOT_APPROVED);
    expect(reopenRefusal({ ...approvedLatest, isLatest: false })).toMatch(/latest version/);
  });

  it('refuses when the reviewer saw an earlier decision (stale)', () => {
    expect(reopenRefusal({ ...approvedLatest, expectedStatus: 'REJECTED' })).toBe(REOPEN_STALE);
  });

  it('refuses on a completed task, with the reopen-the-task instruction', () => {
    expect(reopenRefusal({ ...approvedLatest, taskCompleted: true })).toBe(REOPEN_TASK_COMPLETED);
  });
});

describe('a revision subtask answers a rejected or changes-requested design', () => {
  const answered = { deliverableStatus: 'REJECTED', versionStatus: 'REJECTED', isLatest: true };

  it('is allowed for the latest rejected or changes-requested version', () => {
    expect(revisionSourceRefusal(answered)).toBeNull();
    expect(
      revisionSourceRefusal({ deliverableStatus: 'CHANGES_REQUESTED', versionStatus: 'CHANGES_REQUESTED', isLatest: true }),
    ).toBeNull();
  });

  it('is refused for an approved, pending or superseded design', () => {
    expect(revisionSourceRefusal({ ...answered, deliverableStatus: 'APPROVED', versionStatus: 'APPROVED' })).toBe(
      REVISION_NOT_REJECTED,
    );
    expect(revisionSourceRefusal({ ...answered, versionStatus: 'PENDING_APPROVAL' })).toBe(REVISION_NOT_REJECTED);
    expect(revisionSourceRefusal({ ...answered, isLatest: false })).toMatch(/latest version/);
  });
});
