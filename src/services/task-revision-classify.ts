import { DeliverableApprovalState } from '../types';

/**
 * Decides whether one task left Under Review by a design decision made before the synchronization fix should be returned
 * for revision. Pure: it reads only the facts it is given, so the rules can be tested without a database.
 *
 * A task is repaired only when every condition holds:
 *  - it is still Under Review and not completed;
 *  - no required design awaits a decision;
 *  - its latest revision-needing design decision (rejected or changes requested) has a known time;
 *  - the task was not legitimately resubmitted after that decision.
 */
export interface StuckRevisionFacts {
  underReview: boolean;
  completed: boolean;
  awaitingCount: number;
  blocking: { status: DeliverableApprovalState; decidedAt: Date | null } | null;
  /** The latest time the assignee submitted the task for review, from the activity log. */
  lastSubmittedAt: Date | null;
  /** Who made the revision-needing decision. The repair is attributed to them; without one nothing is changed. */
  reviewerId: number | null;
}

export type StuckRevisionDecision =
  | { repair: true }
  | {
      repair: false;
      reason:
        | 'NOT_UNDER_REVIEW'
        | 'COMPLETED'
        | 'AWAITING_DECISION'
        | 'NO_REVISION_NEEDED'
        | 'DECISION_TIME_UNKNOWN'
        | 'REVIEWER_UNKNOWN'
        | 'RESUBMITTED_AFTER_DECISION';
    };

export function classifyStuckRevision(facts: StuckRevisionFacts): StuckRevisionDecision {
  if (!facts.underReview) return { repair: false, reason: 'NOT_UNDER_REVIEW' };
  if (facts.completed) return { repair: false, reason: 'COMPLETED' };
  if (facts.awaitingCount > 0) return { repair: false, reason: 'AWAITING_DECISION' };
  if (!facts.blocking) return { repair: false, reason: 'NO_REVISION_NEEDED' };
  if (!facts.blocking.decidedAt) return { repair: false, reason: 'DECISION_TIME_UNKNOWN' };
  if (facts.reviewerId === null) return { repair: false, reason: 'REVIEWER_UNKNOWN' };
  if (facts.lastSubmittedAt && facts.lastSubmittedAt.getTime() >= facts.blocking.decidedAt.getTime()) {
    return { repair: false, reason: 'RESUBMITTED_AFTER_DECISION' };
  }
  return { repair: true };
}
