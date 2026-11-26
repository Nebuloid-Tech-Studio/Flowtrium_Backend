/**
 * Who may change a subtask's stored status through a generic edit.
 *
 * The review state belongs to the review actions (submit, approve, reject, request changes). A generic edit
 * (the subtask form) always sends the status it was opened with, so a save made after the subtask was submitted
 * would otherwise move it out of Under Review and silently remove the approval actions. The parent-task update
 * already protects review status; this keeps subtasks consistent with it.
 *
 * Completion is decided by the completed flag, so a request that sets completion is not blocked here.
 */
export interface SubtaskStatusEdit {
  currentStatusId: string;
  currentStatusName: string | null | undefined;
  requestedStatusId: string;
  completionRequested: boolean;
}

export function isUnderReviewName(name: string | null | undefined): boolean {
  return (name ?? '').trim().toLowerCase() === 'under review';
}

export function subtaskStatusEditAllowed(edit: SubtaskStatusEdit): boolean {
  if (edit.completionRequested) return true;
  if (edit.requestedStatusId === edit.currentStatusId) return true;
  return !isUnderReviewName(edit.currentStatusName);
}
