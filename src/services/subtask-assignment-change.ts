/**
 * What a subtask's assignee change means for two things: who is told they now have it, and whose membership of the
 * subtask ends, so it leaves their list and their access. Pure, so the rule can be tested on its own.
 *
 * - No change (the field was not sent, or it is the same person) notifies nobody and releases nobody. Unrelated edits
 *   therefore never send a notification.
 * - A new assignee is notified. The previous assignee, if there was one, is released.
 * - Unassigning releases the previous assignee and notifies nobody.
 */
export interface SubtaskAssignmentChange {
  notifyUserId: number | null;
  releaseUserId: number | null;
}

export function subtaskAssignmentChange(
  previousAssigneeId: number | null,
  nextAssigneeId: number | null | undefined,
): SubtaskAssignmentChange {
  if (nextAssigneeId === undefined || nextAssigneeId === previousAssigneeId) {
    return { notifyUserId: null, releaseUserId: null };
  }
  return {
    notifyUserId: nextAssigneeId,
    releaseUserId: previousAssigneeId,
  };
}
