import { Response, NextFunction } from 'express';
import { sendError } from './response';
import { STATUS_RULE_MESSAGES } from '../services/task-status-rules';
import { FILE_EXPIRED_MESSAGE } from '../services/design-expiry';
import { SubtaskDeadlineError } from '../services/subtask-deadline-rules';
import { DESIGN_REOPEN_MESSAGES, REOPEN_TASK_OWNER_ONLY } from '../services/design-reopen-rules';
import { DESIGN_WITHDRAW_MESSAGES } from '../services/design-withdrawal-rules';
import { REVISION_MESSAGES } from '../services/revision-rules';

export interface BlockingDeliverableInfo {
  id: string;
  name: string;
  approvalStatus: string | null;
  latestVersionNumber: number | null;
}

export const REQUIRED_DELIVERABLES_NOT_APPROVED = 'REQUIRED_DELIVERABLES_NOT_APPROVED';

export class DeliverableApprovalGateError extends Error {
  public readonly code = REQUIRED_DELIVERABLES_NOT_APPROVED;
  public readonly blockingDeliverables: BlockingDeliverableInfo[];

  constructor(
    blockingDeliverables: BlockingDeliverableInfo[],
    message = 'Task cannot be approved until all required deliverables are approved.',
  ) {
    super(message);
    this.name = 'DeliverableApprovalGateError';
    this.blockingDeliverables = blockingDeliverables;
  }
}

const NOT_FOUND = new Set([
  'Task not found',
  'Project not found',
  'Comment not found',
  'Attachment not found',
  'Subtask not found',
  'Deliverable not found',
  'Version not found',
  'Annotation not found',
  'Department not found in your organization',
  'Assignee not found in your organization',
  'Task status not found in your organization',
  'No task status found. Please create a task status first.',
  'Under Review status not found. Configure a "Under Review" task status.',
  'Completed status not found. Configure a completed task status.',
  'Revision status not found. Configure a task status.',
  'File not available for download',
  'Drive file not found',
  'Drive folder not found',
  'Folder not found',
]);

const BAD_REQUEST = new Set([
  'Cannot submit a completed task for review',
  'Only the Owner can mark a task Completed directly. Submit it for review instead.',
  'Use "Submit for review" or "Ask for revision" to move a task into review.',
  'Task is already under review',
  'Task is already completed',
  'Task is not submitted for review',
  'Task is already fully approved',
  'Approval workflow is disabled for this organization',
  'Subtasks cannot contain subtasks',
  'Invalid delivery type',
  'A file or URL is required',
  'LINK versions require a URL instead of a file',
  'This deliverable does not participate in approval',
  'Version is not pending approval',
  'Cannot make a decision on a non-current version',
  'Cannot delete a deliverable that has entered the approval workflow',
  'x must be between 0 and 1',
  'y must be between 0 and 1',
  'Comment cannot be empty',
  'Comment must be at most 2000 characters',
  'Drive file access denied',
  'Unable to download file from Google Drive',
  'Unable to upload file to Google Drive',
  'Unable to create Drive folder structure',
  'Google refresh token is invalid or revoked. Please reconnect.',
  'Google Drive integration is disconnected. Please reconnect.',
  'Google Drive integration has an error. Please reconnect.',
  'Deadline is required',
  'Folder name is required',
  'Folder name must be at most 100 characters',
  'A folder with this name already exists',
  'Search needs at least 2 characters',
  'This task is under review. Designs can be changed once the review is finished.',
  'This design is not part of an active review. It can be decided once the task is submitted for review.',
  'There is no unsubmitted draft to remove',
  'Comments can be added once the design is submitted',
  'The assignee has designs that are not submitted yet. Ask them to submit this task for review.',
  'The task changed while you were deciding. Reload and try again.',
  'Only a subtask design can be integrated into its parent task',
  'This project is completed, so its tasks are locked',
  'Only the latest version of a design can be integrated',
  'Approve this design before integrating it into the task',
  'This design is already integrated into the task',
  ...STATUS_RULE_MESSAGES,
  ...DESIGN_REOPEN_MESSAGES,
  ...DESIGN_WITHDRAW_MESSAGES,
  ...REVISION_MESSAGES,
]);

export function handleTaskServiceError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof SubtaskDeadlineError) {
    sendError(res, err.message, 400);
    return;
  }
  if (err instanceof DeliverableApprovalGateError) {
    res.status(400).json({
      success: false,
      code: err.code,
      message: err.message,
      blockingDeliverables: err.blockingDeliverables,
    });
    return;
  }

  const message = err instanceof Error ? err.message : 'Unknown error';

  if (message === 'Forbidden') {
    sendError(res, message, 403);
    return;
  }
  if (message === REOPEN_TASK_OWNER_ONLY) {
    sendError(res, message, 403);
    return;
  }
  if (message === FILE_EXPIRED_MESSAGE) {
    sendError(res, message, 410);
    return;
  }
  if (NOT_FOUND.has(message)) {
    sendError(res, message, 404);
    return;
  }
  if (BAD_REQUEST.has(message)) {
    sendError(res, message, 400);
    return;
  }
  next(err);
}
