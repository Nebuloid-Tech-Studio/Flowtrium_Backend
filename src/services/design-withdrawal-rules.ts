/**
 * Rules for removing a design from the active submission, and for withdrawing a design from review. Pure: the database
 * checks and locks live in task-deliverable.service.
 *
 * Removal and withdrawal are logical. The design keeps every version, decision, rejection reason, annotation and activity
 * entry; no file is deleted. A withdrawn design is not a required approval, so it cannot block task approval and is not a
 * reviewer obligation. A new version submitted later clears the withdrawal.
 */
import { DeliverableApprovalState } from '../types';

export const WITHDRAW_PROJECT_CLOSED = 'This project is closed. Its designs cannot be removed or withdrawn.';
export const WITHDRAW_TASK_COMPLETED = 'This task is completed. Its designs cannot be removed or withdrawn here.';
export const WITHDRAW_ALREADY = 'This design has already been removed from the submission.';
export const WITHDRAW_APPROVED =
  'An approved design cannot be removed from the submission. Change its decision first, then remove it.';
export const WITHDRAW_NOT_IN_REVIEW =
  'Only a design awaiting review can be withdrawn from review, and only while the task is under review.';
export const WITHDRAW_NOT_SUBMITTED = 'This design was never submitted. Use Remove draft instead.';
export const WITHDRAWN_NO_DECISION = 'This design was removed from the submission, so it cannot be decided.';
export const WITHDRAWN_NO_REVISION = 'A removed design cannot get a revision subtask.';

export const DESIGN_WITHDRAW_MESSAGES: readonly string[] = [
  WITHDRAW_PROJECT_CLOSED,
  WITHDRAW_TASK_COMPLETED,
  WITHDRAW_ALREADY,
  WITHDRAW_APPROVED,
  WITHDRAW_NOT_IN_REVIEW,
  WITHDRAW_NOT_SUBMITTED,
  WITHDRAWN_NO_DECISION,
  WITHDRAWN_NO_REVISION,
];

export type WithdrawalKind = 'WITHDRAWN_FROM_REVIEW' | 'REMOVED';

/** What withdrawing this design would do, or why it may not happen. Checked against the locked rows. */
export function withdrawalPlan(facts: {
  status: DeliverableApprovalState | null;
  alreadyWithdrawn: boolean;
  inReview: boolean;
  taskCompleted: boolean;
}): { ok: true; kind: WithdrawalKind } | { ok: false; message: string } {
  if (facts.taskCompleted) return { ok: false, message: WITHDRAW_TASK_COMPLETED };
  if (facts.alreadyWithdrawn) return { ok: false, message: WITHDRAW_ALREADY };
  if (facts.status === DeliverableApprovalState.PENDING_APPROVAL) {
    return facts.inReview
      ? { ok: true, kind: 'WITHDRAWN_FROM_REVIEW' }
      : { ok: false, message: WITHDRAW_NOT_IN_REVIEW };
  }
  if (facts.status === DeliverableApprovalState.REJECTED || facts.status === DeliverableApprovalState.CHANGES_REQUESTED) {
    return { ok: true, kind: 'REMOVED' };
  }
  if (facts.status === DeliverableApprovalState.APPROVED) return { ok: false, message: WITHDRAW_APPROVED };
  return { ok: false, message: WITHDRAW_NOT_SUBMITTED };
}
