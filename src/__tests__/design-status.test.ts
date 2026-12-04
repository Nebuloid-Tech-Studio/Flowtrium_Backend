import { DeliverableApprovalState } from '../types';
import { effectiveApprovalStatus } from '../services/design-status';

const approved = DeliverableApprovalState.APPROVED;

describe('effective design status', () => {
  it('presents a non-approved own decision as itself, whatever revision or higher state is given', () => {
    for (const ownStatus of [
      DeliverableApprovalState.PENDING_APPROVAL,
      DeliverableApprovalState.REJECTED,
      DeliverableApprovalState.CHANGES_REQUESTED,
      DeliverableApprovalState.DRAFT,
      null,
    ]) {
      expect(
        effectiveApprovalStatus({
          ownStatus,
          revision: { decision: DeliverableApprovalState.REJECTED },
          higher: { exists: true, status: approved },
        }),
      ).toBe(ownStatus);
    }
  });

  it('stands approved when nothing is open and no higher level applies', () => {
    expect(effectiveApprovalStatus({ ownStatus: approved, revision: null, higher: null })).toBe(approved);
  });

  it('stands approved once every applicable higher level has approved the same version too', () => {
    expect(
      effectiveApprovalStatus({ ownStatus: approved, revision: null, higher: { exists: true, status: approved } }),
    ).toBe(approved);
  });

  it('turns an owner rejection red, overriding the approved presentation, from an open revision round', () => {
    expect(
      effectiveApprovalStatus({
        ownStatus: approved,
        revision: { decision: DeliverableApprovalState.REJECTED },
        higher: null,
      }),
    ).toBe(DeliverableApprovalState.REJECTED);
  });

  it('turns any other open revision round amber, not red', () => {
    expect(
      effectiveApprovalStatus({ ownStatus: approved, revision: { decision: DeliverableApprovalState.CHANGES_REQUESTED }, higher: null }),
    ).toBe(DeliverableApprovalState.CHANGES_REQUESTED);
    expect(effectiveApprovalStatus({ ownStatus: approved, revision: { decision: null }, higher: null })).toBe(
      DeliverableApprovalState.CHANGES_REQUESTED,
    );
  });

  it('does not imply final approval while a higher level still has it pending', () => {
    expect(
      effectiveApprovalStatus({
        ownStatus: approved,
        revision: null,
        higher: { exists: true, status: null },
      }),
    ).toBe(DeliverableApprovalState.PENDING_APPROVAL);
  });

  it('mirrors a higher level that rejected or asked for changes, even with no revision round logged yet', () => {
    expect(
      effectiveApprovalStatus({ ownStatus: approved, revision: null, higher: { exists: true, status: DeliverableApprovalState.REJECTED } }),
    ).toBe(DeliverableApprovalState.REJECTED);
    expect(
      effectiveApprovalStatus({
        ownStatus: approved,
        revision: null,
        higher: { exists: true, status: DeliverableApprovalState.CHANGES_REQUESTED },
      }),
    ).toBe(DeliverableApprovalState.CHANGES_REQUESTED);
  });

  it('prefers the revision round over a stale higher-level reading when both are given', () => {
    expect(
      effectiveApprovalStatus({
        ownStatus: approved,
        revision: { decision: DeliverableApprovalState.REJECTED },
        higher: { exists: true, status: approved },
      }),
    ).toBe(DeliverableApprovalState.REJECTED);
  });
});
