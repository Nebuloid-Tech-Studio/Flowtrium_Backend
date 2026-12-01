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

/** Refused when someone other than the assignee tries to start the work. Management rights never start it. */
export const START_WORK_NOT_ASSIGNEE = 'Only the person this work is assigned to can start it.';

/** Statuses from which the assignee may start, or resume, work. */
const STARTABLE_STATUS_NAMES = ['pending', 'assigned', 'revision required'];

/** Whether a status change begins work: it moves the item into In Progress from a status that is not In Progress. */
export function isStartingWork(currentName: string | null | undefined, targetName: string): boolean {
  return nameOf(targetName) === 'in progress' && nameOf(currentName ?? '') !== 'in progress';
}

/**
 * Who may begin work: only the assignee. Owners, Managers, co-managers, project members and the assigner do not start
 * somebody else's work, though they keep every other right their role gives them.
 */
export function startWorkRefusal(facts: {
  isAssignee: boolean;
  currentName: string | null | undefined;
  targetName: string;
}): string | null {
  if (!isStartingWork(facts.currentName, facts.targetName)) return null;
  return facts.isAssignee ? null : START_WORK_NOT_ASSIGNEE;
}

/** Whether the Start work button may be offered: the assignee, on work that is waiting to start, in an open project. */
export function canOfferStartWork(facts: {
  isAssignee: boolean;
  currentName: string;
  currentCompleted: boolean;
  projectCompleted: boolean;
  projectArchived?: boolean;
}): boolean {
  if (!facts.isAssignee || facts.currentCompleted || facts.projectCompleted || facts.projectArchived) return false;
  return STARTABLE_STATUS_NAMES.includes(nameOf(facts.currentName));
}
