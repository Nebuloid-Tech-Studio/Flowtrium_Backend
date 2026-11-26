/**
 * Decides whether one subtask whose design is still awaiting review has lost its Under Review status, and so needs its
 * review state put back. Pure: the rules are tested without a database.
 *
 * A subtask is repaired only when all of these hold:
 *  - it is a subtask, not completed, and not already Under Review;
 *  - at least one required design still awaits a decision (its latest version is pending);
 *  - the assignee submitted it for review, and nothing has decided or sent it back since that submission.
 */
export interface SubtaskReviewFacts {
  isSubtask: boolean;
  completed: boolean;
  underReview: boolean;
  pendingDesignCount: number;
  /** The latest submission for review, from the activity log. */
  lastSubmittedAt: Date | null;
  /** The latest approval, rejection or request for changes on this subtask, from the activity log. */
  lastDecisionAt: Date | null;
}

export type SubtaskReviewRepairDecision =
  | { repair: true }
  | {
      repair: false;
      reason:
        | 'NOT_A_SUBTASK'
        | 'COMPLETED'
        | 'ALREADY_UNDER_REVIEW'
        | 'NO_PENDING_DESIGN'
        | 'NEVER_SUBMITTED'
        | 'DECIDED_SINCE_SUBMISSION';
    };

export function classifySubtaskReviewRepair(facts: SubtaskReviewFacts): SubtaskReviewRepairDecision {
  if (!facts.isSubtask) return { repair: false, reason: 'NOT_A_SUBTASK' };
  if (facts.completed) return { repair: false, reason: 'COMPLETED' };
  if (facts.underReview) return { repair: false, reason: 'ALREADY_UNDER_REVIEW' };
  if (facts.pendingDesignCount === 0) return { repair: false, reason: 'NO_PENDING_DESIGN' };
  if (!facts.lastSubmittedAt) return { repair: false, reason: 'NEVER_SUBMITTED' };
  if (facts.lastDecisionAt && facts.lastDecisionAt.getTime() >= facts.lastSubmittedAt.getTime()) {
    return { repair: false, reason: 'DECIDED_SINCE_SUBMISSION' };
  }
  return { repair: true };
}
