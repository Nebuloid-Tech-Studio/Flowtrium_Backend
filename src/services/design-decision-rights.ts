/**
 * Whether one viewer may decide one design version. This is the rule the decision endpoint enforces, stated once so the
 * version listing can tell the page the truth instead of the page guessing from the task's review state.
 *
 * A design is decided only while it is part of an active review round, so nothing can be approved before it is
 * submitted. The task's own completion still needs the task review and every required design approved. Pure, so the rule
 * is testable.
 */
export interface DesignDecisionFacts {
  /** The deliverable requires approval. */
  requiresApproval: boolean;
  /** This version is awaiting a decision. */
  pending: boolean;
  /** This is the deliverable's latest submitted version. Older versions are never decided. */
  latest: boolean;
  /** The task is in an active review round: it was submitted and is still Under Review. */
  inReviewRound: boolean;
  /** The viewer may approve at the manager stage (Owner, delegating assigner, project manager, co-manager with rights). */
  canApproveStage: boolean;
  /** The viewer is the assignee of the task (or subtask). */
  isAssignee: boolean;
  /** The viewer is an organization Owner. The Owner may decide even on their own work. */
  isOwner: boolean;
  /** The viewer uploaded this version. */
  isUploader: boolean;
}

export function canDecideDesignVersion(facts: DesignDecisionFacts): boolean {
  if (!facts.requiresApproval || !facts.pending || !facts.latest || !facts.inReviewRound) return false;
  if (!facts.canApproveStage) return false;
  if (facts.isAssignee && !facts.isOwner) return false;
  if (facts.isUploader && !facts.isOwner) return false;
  return true;
}
