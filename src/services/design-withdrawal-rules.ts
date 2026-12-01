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
export const WITHDRAW_NOT_SUBMITTED = 'This design was never submitted. Use Remove draft instead.';
export const WITHDRAWN_NO_DECISION = 'This design was removed from the submission, so it cannot be decided.';
export const WITHDRAWN_NO_REVISION = 'A removed design cannot get a revision subtask.';

export const RETURN_SUBTASK_COMPLETED =
  'A completed subtask cannot be returned. Its completion stays on record; it must be reopened first.';
export const RETURN_ALREADY = 'This design was already returned to its contributor for this round of review.';
export const RETURN_NO_CONTRIBUTOR = 'No contributor is on record for this design, so the subtask cannot be returned.';
export const RETURN_CONTRIBUTOR_INACTIVE =
  'The original contributor is no longer an active member of this organization, so the subtask cannot be returned to them.';
export const RETURN_NOT_REVISABLE = 'Only a rejected or changes-requested design can be returned to its contributor.';

export const DESIGN_WITHDRAW_MESSAGES: readonly string[] = [
  WITHDRAW_PROJECT_CLOSED,
  WITHDRAW_TASK_COMPLETED,
  WITHDRAW_ALREADY,
  WITHDRAW_NOT_SUBMITTED,
  WITHDRAWN_NO_DECISION,
  WITHDRAWN_NO_REVISION,
  RETURN_SUBTASK_COMPLETED,
  RETURN_ALREADY,
  RETURN_NO_CONTRIBUTOR,
  RETURN_CONTRIBUTOR_INACTIVE,
  RETURN_NOT_REVISABLE,
];

/** The kind is recorded in the activity log. The approval record itself is never changed by a removal. */
export type WithdrawalKind = 'WITHDRAWN_FROM_REVIEW' | 'REMOVED' | 'REMOVED_APPROVED';

/**
 * What removing this design would do, or why it may not happen. Any submitted design may be removed by its assignee,
 * whatever its status; a design never submitted is removed as a draft instead (existing behaviour).
 */
export function withdrawalPlan(facts: {
  status: DeliverableApprovalState | null;
  alreadyWithdrawn: boolean;
  taskCompleted: boolean;
}): { ok: true; kind: WithdrawalKind } | { ok: false; message: string } {
  if (facts.taskCompleted) return { ok: false, message: WITHDRAW_TASK_COMPLETED };
  if (facts.alreadyWithdrawn) return { ok: false, message: WITHDRAW_ALREADY };
  if (facts.status === DeliverableApprovalState.PENDING_APPROVAL) return { ok: true, kind: 'WITHDRAWN_FROM_REVIEW' };
  if (facts.status === DeliverableApprovalState.APPROVED) return { ok: true, kind: 'REMOVED_APPROVED' };
  if (facts.status === DeliverableApprovalState.REJECTED || facts.status === DeliverableApprovalState.CHANGES_REQUESTED) {
    return { ok: true, kind: 'REMOVED' };
  }
  return { ok: false, message: WITHDRAW_NOT_SUBMITTED };
}
