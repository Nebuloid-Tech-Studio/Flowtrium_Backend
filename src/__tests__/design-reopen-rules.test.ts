import { DeliverableApprovalState } from '../types';
import {
  REOPEN_NOT_APPROVED,
  REOPEN_NOT_LATEST,
  REOPEN_PROJECT_ARCHIVED,
  REOPEN_PROJECT_COMPLETED,
  REOPEN_REASON_REQUIRED,
  REOPEN_STALE,
  REOPEN_TARGET_INVALID,
  REOPEN_TASK_CONFIRM_REQUIRED,
  REOPEN_TASK_OWNER_ONLY,
  REVISION_NOT_LATEST,
  REVISION_NOT_REJECTED,
  isReopenTarget,
  reopenRefusal,
  revisionSourceRefusal,
} from '../services/design-reopen-rules';
import { isRevisionOpen } from '../services/revision-rules';

const approvedLatest = {
  deliverableStatus: DeliverableApprovalState.APPROVED,
  versionStatus: DeliverableApprovalState.APPROVED,
  expectedStatus: 'APPROVED',
  target: 'CHANGES_REQUESTED',
  reason: 'The logo is too small',
  isLatest: true,
  taskCompleted: false,
  actorIsOwner: false,
  reopenTaskConfirmed: false,
};

const completedByOwner = { ...approvedLatest, taskCompleted: true, actorIsOwner: true };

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

  it('refuses a design that is not approved', () => {
    expect(
      reopenRefusal({ ...approvedLatest, deliverableStatus: DeliverableApprovalState.PENDING_APPROVAL }),
    ).toBe(REOPEN_NOT_APPROVED);
    expect(reopenRefusal({ ...approvedLatest, versionStatus: DeliverableApprovalState.REJECTED })).toBe(REOPEN_NOT_APPROVED);
  });

  it('refuses an older version, which a newer version replaced', () => {
    expect(reopenRefusal({ ...approvedLatest, isLatest: false })).toBe(REOPEN_NOT_LATEST);
  });

  it('refuses when the reviewer saw an earlier decision (stale)', () => {
    expect(reopenRefusal({ ...approvedLatest, expectedStatus: 'REJECTED' })).toBe(REOPEN_STALE);
  });

  it('refuses a completed task for anyone but the Owner, even when confirmed', () => {
    expect(reopenRefusal({ ...approvedLatest, taskCompleted: true, reopenTaskConfirmed: true })).toBe(REOPEN_TASK_OWNER_ONLY);
  });

  it('asks the Owner to confirm before reopening a completed task', () => {
    expect(reopenRefusal({ ...completedByOwner, reopenTaskConfirmed: false })).toBe(REOPEN_TASK_CONFIRM_REQUIRED);
    expect(reopenRefusal({ ...completedByOwner, reopenTaskConfirmed: true })).toBeNull();
  });

  it('has refusal messages for completed and archived projects', () => {
    expect(REOPEN_PROJECT_COMPLETED).toMatch(/Reopen the project first/);
    expect(REOPEN_PROJECT_ARCHIVED).toMatch(/Restore the project first/);
  });
});

describe('a revision answers a rejected or changes-requested design', () => {
  const answered = {
    deliverableStatus: DeliverableApprovalState.REJECTED,
    versionStatus: DeliverableApprovalState.REJECTED,
    isLatest: true,
  };

  it('is allowed for the latest rejected or changes-requested version', () => {
    expect(revisionSourceRefusal(answered)).toBeNull();
    expect(
      revisionSourceRefusal({
        deliverableStatus: DeliverableApprovalState.CHANGES_REQUESTED,
        versionStatus: DeliverableApprovalState.CHANGES_REQUESTED,
        isLatest: true,
      }),
    ).toBeNull();
  });

  it('is refused for an approved or pending design', () => {
    expect(
      revisionSourceRefusal({
        deliverableStatus: DeliverableApprovalState.APPROVED,
        versionStatus: DeliverableApprovalState.APPROVED,
        isLatest: true,
      }),
    ).toBe(REVISION_NOT_REJECTED);
    expect(revisionSourceRefusal({ ...answered, versionStatus: DeliverableApprovalState.PENDING_APPROVAL })).toBe(
      REVISION_NOT_REJECTED,
    );
  });

  it('is refused for a superseded version', () => {
    expect(revisionSourceRefusal({ ...answered, isLatest: false })).toBe(REVISION_NOT_LATEST);
  });
});

describe('a requested revision stays open until it is answered', () => {
  const answering = { versionNumber: 1 };
  it('is open while the version it answers is the latest one submitted', () => {
    expect(isRevisionOpen(answering, { latestVersionNumber: 1, withdrawnAt: null })).toBe(true);
  });
  it('closes when a newer version is submitted or the design is removed', () => {
    expect(isRevisionOpen(answering, { latestVersionNumber: 2, withdrawnAt: null })).toBe(false);
    expect(isRevisionOpen(answering, { latestVersionNumber: 1, withdrawnAt: new Date() })).toBe(false);
    expect(isRevisionOpen(answering, undefined)).toBe(false);
  });
});
