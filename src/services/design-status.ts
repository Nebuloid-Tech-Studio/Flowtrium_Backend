/**
 * The status a design presents to a viewer, layering its own latest decision with any open revision round and the
 * applicable higher-level review (a subtask design integrated into its parent task). Pure: the lookups that gather
 * `revision` and `higher` live in revision-ledger.ts and task-integration.service.ts.
 *
 * Never changes a stored record. `ownStatus` is exactly what the version's own decision is and stays that way; this
 * only decides what badge, section and count the design falls into right now.
 */
import { DeliverableApprovalState } from '../types';

export interface OpenRevisionRound {
  /** The decision that opened this round (the design's own rejection, or a higher level's), when known. */
  decision: DeliverableApprovalState | string | null;
}

export interface HigherLevelReview {
  /** A higher-level copy of this exact version exists (it was integrated into a parent task). */
  exists: boolean;
  /** That copy's own current decision. Null while it has not been decided yet. */
  status: DeliverableApprovalState | null;
}

export interface EffectiveStatusInput {
  ownStatus: DeliverableApprovalState | null;
  /** An unanswered revision round open on this exact design and version, if any. */
  revision: OpenRevisionRound | null;
  /** The applicable higher-level review of this version, or null when none applies (never integrated). */
  higher: HigherLevelReview | null;
}

/**
 * - Anything other than an approved own decision presents as itself: a pending, rejected, changes-requested or draft
 *   record already says what it is.
 * - An approved record with an open revision round presents as what reopened it: red for a rejection, amber for
 *   anything else. This is the only thing that can turn an approved record red or amber.
 * - Short of that, an approved record stands only once every applicable higher level has approved the same version
 *   too. A higher level that rejected or asked for changes presents the same way; one still deciding presents as
 *   Pending Review. A design that was never sent to a higher level is unaffected.
 */
export function effectiveApprovalStatus(input: EffectiveStatusInput): DeliverableApprovalState | null {
  const { ownStatus, revision, higher } = input;
  if (ownStatus !== DeliverableApprovalState.APPROVED) return ownStatus;
  if (revision) {
    return revision.decision === DeliverableApprovalState.REJECTED
      ? DeliverableApprovalState.REJECTED
      : DeliverableApprovalState.CHANGES_REQUESTED;
  }
  if (higher?.exists) {
    if (higher.status === DeliverableApprovalState.REJECTED) return DeliverableApprovalState.REJECTED;
    if (higher.status === DeliverableApprovalState.CHANGES_REQUESTED) return DeliverableApprovalState.CHANGES_REQUESTED;
    if (higher.status !== DeliverableApprovalState.APPROVED) return DeliverableApprovalState.PENDING_APPROVAL;
  }
  return DeliverableApprovalState.APPROVED;
}
