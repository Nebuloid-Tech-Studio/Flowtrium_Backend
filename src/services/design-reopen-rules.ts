/**
 * Rules for changing a design's decision after it was made, and for the revision subtask that answers a rejected design.
 * Pure: the database checks and locks live in task-deliverable.service and design-revision-subtask.service.
 *
 * A reopen moves an APPROVED design (its latest version) to one of: Under Review (PENDING_APPROVAL), Needs changes
 * (CHANGES_REQUESTED) or Rejected (REJECTED). The reason is always required. The earlier approval is not erased: it is
 * kept in the activity log with the new decision, and the version row holds the latest decision only.
 */

export const REOPEN_TARGETS = ['PENDING_APPROVAL', 'CHANGES_REQUESTED', 'REJECTED'] as const;
export type ReopenTarget = (typeof REOPEN_TARGETS)[number];

export const REOPEN_REASON_MIN_LENGTH = 5;

export const REOPEN_REASON_REQUIRED = 'Give a reason for changing an approved design (at least 5 characters).';
export const REOPEN_TARGET_INVALID = 'Choose where to move the approved design: Under Review, Needs changes or Rejected.';
export const REOPEN_NOT_APPROVED = 'Only an approved design can be changed this way.';
export const REOPEN_NOT_LATEST = 'Only the latest version of a design can be changed.';
export const REOPEN_TASK_COMPLETED = 'This task is completed. Reopen the task first, then change this design.';
export const REOPEN_STALE =
  'This design was decided again while you were looking at it. Reload the page and try again.';

export const REVISION_NOT_REJECTED = 'Only a design that was rejected or needs changes can have a revision subtask.';
export const REVISION_NOT_LATEST = 'A revision subtask can only answer the latest version of a design.';
export const REVISION_OPEN = 'A revision subtask already exists for this round of feedback.';
export const REVISION_TITLE_REQUIRED = 'Give the revision subtask a title.';

/** A reservation older than this came from a request that stopped before its subtask was saved. */
export const REVISION_RESERVATION_STALE_MS = 5 * 60 * 1000;

export function isReopenTarget(value: unknown): value is ReopenTarget {
  return typeof value === 'string' && (REOPEN_TARGETS as readonly string[]).includes(value);
}

/** Why the requested reopen may not happen, or null when it may. Checked against the locked rows. */
export function reopenRefusal(facts: {
  deliverableStatus: string;
  versionStatus: string;
  expectedStatus: string;
  target: string;
  reason: string;
  isLatest: boolean;
  taskCompleted: boolean;
}): string | null {
  if (!isReopenTarget(facts.target)) return REOPEN_TARGET_INVALID;
  if (facts.reason.trim().length < REOPEN_REASON_MIN_LENGTH) return REOPEN_REASON_REQUIRED;
  if (!facts.isLatest) return REOPEN_NOT_LATEST;
  if (facts.deliverableStatus !== 'APPROVED' || facts.versionStatus !== 'APPROVED') return REOPEN_NOT_APPROVED;
  // The reviewer saw an earlier decision: a decision made since then must not be silently changed.
  if (facts.expectedStatus !== 'APPROVED') return REOPEN_STALE;
  if (facts.taskCompleted) return REOPEN_TASK_COMPLETED;
  return null;
}

/** Why a revision subtask may not answer this design version, or null when it may. */
export function revisionSourceRefusal(facts: {
  deliverableStatus: string;
  versionStatus: string;
  isLatest: boolean;
}): string | null {
  if (!facts.isLatest) return REVISION_NOT_LATEST;
  const answered = ['CHANGES_REQUESTED', 'REJECTED'];
  if (!answered.includes(facts.versionStatus) || !answered.includes(facts.deliverableStatus)) {
    return REVISION_NOT_REJECTED;
  }
  return null;
}

/** Every refusal message above: the error mapper turns these into 400 responses. */
export const DESIGN_REOPEN_MESSAGES: readonly string[] = [
  REOPEN_REASON_REQUIRED,
  REOPEN_TARGET_INVALID,
  REOPEN_NOT_APPROVED,
  REOPEN_NOT_LATEST,
  REOPEN_TASK_COMPLETED,
  REOPEN_STALE,
  REVISION_NOT_REJECTED,
  REVISION_NOT_LATEST,
  REVISION_TITLE_REQUIRED,
];
