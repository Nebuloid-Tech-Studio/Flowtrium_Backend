/**
 * Rules for changing a design's decision after it was made, and for the revision subtasks that answer a rejected design.
 * Pure: the database checks and locks live in task-deliverable.service and design-revision-subtask.service.
 *
 * A reopen moves an APPROVED design (its latest version) to one of: Under Review (PENDING_APPROVAL), Needs changes
 * (CHANGES_REQUESTED) or Rejected (REJECTED). The reason is always required. The earlier approval is kept in the activity
 * log with the new decision; the version row holds the latest decision only.
 *
 * A completed parent task is reopened with the design, but only by the Owner (the same person who may send a completed task
 * back), and only after the reviewer confirms it. A completed or archived project is never reopened by this path.
 */
import { DeliverableApprovalState } from '../types';

export const REOPEN_TARGETS = ['PENDING_APPROVAL', 'CHANGES_REQUESTED', 'REJECTED'] as const;
export type ReopenTarget = (typeof REOPEN_TARGETS)[number];

export const REOPEN_REASON_MIN_LENGTH = 5;

export const REOPEN_REASON_REQUIRED = 'Give a reason for changing an approved design (at least 5 characters).';
export const REOPEN_TARGET_INVALID = 'Choose where to move the approved design: Under Review, Needs changes or Rejected.';
export const REOPEN_NOT_APPROVED = 'Only an approved design can be changed this way.';
export const REOPEN_NOT_LATEST = 'Only the latest version of a design can be changed. This version was replaced by a newer one.';
export const REOPEN_STALE =
  'This design was decided again while you were looking at it. Reload the page and try again.';
export const REOPEN_TASK_CONFIRM_REQUIRED =
  'This design belongs to a completed task. Confirm that the task will be reopened too.';
export const REOPEN_TASK_OWNER_ONLY =
  'Only the Owner can reopen a completed task, so only the Owner can change this design.';
export const REOPEN_PROJECT_COMPLETED = 'This project is completed. Reopen the project first, then change this design.';
export const REOPEN_PROJECT_ARCHIVED = 'This project is archived. Restore the project first, then change this design.';

export const REVISION_NOT_REJECTED = 'Only a design that was rejected or needs changes can have a revision subtask.';
export const REVISION_NOT_LATEST = 'A revision subtask can only answer the latest version of a design.';
export const REVISION_TITLE_REQUIRED = 'Give the revision subtask a title.';
export const REVISION_KEY_INVALID = 'The request is missing its identifier. Reload the page and try again.';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,64}$/;

export function isReopenTarget(value: unknown): value is ReopenTarget {
  return typeof value === 'string' && (REOPEN_TARGETS as readonly string[]).includes(value);
}

/** A key a client makes once per action and resends unchanged when it retries. */
export function isIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && IDEMPOTENCY_KEY.test(value);
}

/** Why the requested reopen may not happen, or null when it may. Checked against the locked rows. */
export function reopenRefusal(facts: {
  deliverableStatus: DeliverableApprovalState | null;
  versionStatus: DeliverableApprovalState | null;
  expectedStatus: string;
  target: string;
  reason: string;
  isLatest: boolean;
  taskCompleted: boolean;
  actorIsOwner: boolean;
  reopenTaskConfirmed: boolean;
}): string | null {
  if (!isReopenTarget(facts.target)) return REOPEN_TARGET_INVALID;
  if (facts.reason.trim().length < REOPEN_REASON_MIN_LENGTH) return REOPEN_REASON_REQUIRED;
  if (!facts.isLatest) return REOPEN_NOT_LATEST;
  if (
    facts.deliverableStatus !== DeliverableApprovalState.APPROVED ||
    facts.versionStatus !== DeliverableApprovalState.APPROVED
  ) {
    return REOPEN_NOT_APPROVED;
  }
  // The reviewer saw an earlier decision: a decision made since then must not be silently changed.
  if (facts.expectedStatus !== 'APPROVED') return REOPEN_STALE;
  if (facts.taskCompleted) {
    if (!facts.actorIsOwner) return REOPEN_TASK_OWNER_ONLY;
    if (!facts.reopenTaskConfirmed) return REOPEN_TASK_CONFIRM_REQUIRED;
  }
  return null;
}

/** Why a revision subtask may not answer this design version, or null when it may. */
export function revisionSourceRefusal(facts: {
  deliverableStatus: DeliverableApprovalState | null;
  versionStatus: DeliverableApprovalState | null;
  isLatest: boolean;
}): string | null {
  if (!facts.isLatest) return REVISION_NOT_LATEST;
  const answered: Array<DeliverableApprovalState | null> = [
    DeliverableApprovalState.CHANGES_REQUESTED,
    DeliverableApprovalState.REJECTED,
  ];
  if (!answered.includes(facts.versionStatus) || !answered.includes(facts.deliverableStatus)) {
    return REVISION_NOT_REJECTED;
  }
  return null;
}

/** Every refusal message above: the error mapper turns these into 400 responses (403 for the Owner-only case). */
export const DESIGN_REOPEN_MESSAGES: readonly string[] = [
  REOPEN_REASON_REQUIRED,
  REOPEN_TARGET_INVALID,
  REOPEN_NOT_APPROVED,
  REOPEN_NOT_LATEST,
  REOPEN_STALE,
  REOPEN_TASK_CONFIRM_REQUIRED,
  REOPEN_PROJECT_COMPLETED,
  REOPEN_PROJECT_ARCHIVED,
  REVISION_NOT_REJECTED,
  REVISION_NOT_LATEST,
  REVISION_TITLE_REQUIRED,
  REVISION_KEY_INVALID,
];
