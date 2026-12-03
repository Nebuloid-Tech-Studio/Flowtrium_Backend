/** Messages and pure rules for revising existing work. Tasks and subtasks follow the same rules. */

export const REVISION_REVIEW_OPEN =
  'This review is still open. Decide the remaining designs first, then request the revision.';
export const REVISION_ALREADY =
  'A revision was already requested for this round. To give the work to someone else, reassign it.';
export const REVISION_NEWER_VERSION =
  'A newer version of this design was already submitted on the subtask. Review it there, then add it to this task.';
export const REVISION_NOT_RETURNED = 'Only work that was rejected or sent back for changes can be revised.';
export const REVISION_ON_DESIGN = 'A design of this work was sent back. Request the revision on that design.';
export const REVISION_ASSIGNEE_REQUIRED = 'Choose who will make the revision.';
export const REVISION_ASSIGNEE_INACTIVE = 'The current assignee is no longer active. Choose someone else for the revision.';
export const REVISION_UNANSWERED =
  'A revision was requested for a design of this task. Upload the corrected design before submitting.';
export const REVISE_AT_SOURCE =
  'This design comes from a subtask. Request a revision there, then add the corrected version to this task.';

export const REVISION_MESSAGES: readonly string[] = [
  REVISION_REVIEW_OPEN,
  REVISION_ALREADY,
  REVISION_NEWER_VERSION,
  REVISION_NOT_RETURNED,
  REVISION_ON_DESIGN,
  REVISION_ASSIGNEE_REQUIRED,
  REVISION_ASSIGNEE_INACTIVE,
  REVISION_UNANSWERED,
  REVISE_AT_SOURCE,
];

export interface RevisedDesign {
  latestVersionNumber: number | null;
  withdrawnAt: Date | null;
}

/** A revision is open until a version newer than the one it answers has been submitted, or the design is removed. */
export function isRevisionOpen(request: { versionNumber: number | null }, design: RevisedDesign | null | undefined): boolean {
  if (!design || design.withdrawnAt !== null || request.versionNumber === null) return false;
  return (design.latestVersionNumber ?? 0) <= request.versionNumber;
}
