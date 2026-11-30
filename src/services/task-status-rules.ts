/**
 * What a plain status edit may do. A "plain edit" is anything that is not a review action: the task or subtask form,
 * the subtask checkbox, a progress update, or a direct API call. Submit, Approve, Ask for revision and Reopen are the
 * only ways into and out of review, for everyone including the Owner. Pure, so the rules are testable.
 */

export const STATUS_REVIEW_BLOCKED = 'Use "Submit for review" or "Ask for revision" to move a task into review.';
export const LEAVE_REVIEW_BLOCKED = 'This is under review. Approve it or ask for a revision to move it.';
export const COMPLETE_NEEDS_APPROVAL =
  'This has been submitted for review, so it is completed by approving it. Submit it again if changes were requested.';
export const COMPLETE_NEEDS_DESIGN_APPROVAL =
  'This has designs that need approval. Submit it for review; it is completed when it is approved.';
export const REOPEN_REQUIRED = 'This was completed through review. Only the Owner can reopen it, using "Reopen Task".';
export const PROJECT_COMPLETED_LOCKED =
  'This project is completed. Reopen the project before adding or reopening its tasks.';

export const PROJECT_ARCHIVED_LOCKED = 'This project is archived. Restore the project before adding tasks.';
export const PROJECT_ARCHIVED_DECISIONS =
  'This project is archived. Restore the project before approving or rejecting work.';

export const STATUS_RULE_MESSAGES = [
  STATUS_REVIEW_BLOCKED,
  LEAVE_REVIEW_BLOCKED,
  COMPLETE_NEEDS_APPROVAL,
  COMPLETE_NEEDS_DESIGN_APPROVAL,
  REOPEN_REQUIRED,
  PROJECT_COMPLETED_LOCKED,
  PROJECT_ARCHIVED_LOCKED,
  PROJECT_ARCHIVED_DECISIONS,
];

export type ReviewPhase = 'none' | 'in_review' | 'revision' | 'completed';

export interface ReviewRequirementFacts {
  currentName: string;
  currentCompleted: boolean;
  /** Where the review history stands. */
  reviewPhase: ReviewPhase;
  /** Designs that must be approved before completion, whatever their state. */
  requiredDesigns: number;
}

const nameOf = (name: string) => name.trim().toLowerCase();

/** Why a plain edit may not mark this task or subtask complete, or null when it may. */
export function completionRefusal(facts: ReviewRequirementFacts): string | null {
  if (nameOf(facts.currentName) === 'under review') return COMPLETE_NEEDS_APPROVAL;
  if (facts.reviewPhase === 'in_review' || facts.reviewPhase === 'revision') return COMPLETE_NEEDS_APPROVAL;
  if (facts.requiredDesigns > 0) return COMPLETE_NEEDS_DESIGN_APPROVAL;
  return null;
}

/** Why a plain edit may not change the status to the target, or null when it may. */
export function statusChangeRefusal(
  facts: ReviewRequirementFacts & { targetName: string; targetCompleted: boolean },
): string | null {
  const target = nameOf(facts.targetName);
  if (target === 'under review' || target === 'revision required') return STATUS_REVIEW_BLOCKED;
  if (nameOf(facts.currentName) === 'under review') {
    return facts.targetCompleted ? COMPLETE_NEEDS_APPROVAL : LEAVE_REVIEW_BLOCKED;
  }
  if (facts.currentCompleted) {
    if (facts.targetCompleted) return null;
    return facts.reviewPhase === 'completed' || facts.requiredDesigns > 0 ? REOPEN_REQUIRED : null;
  }
  return facts.targetCompleted ? completionRefusal(facts) : null;
}
