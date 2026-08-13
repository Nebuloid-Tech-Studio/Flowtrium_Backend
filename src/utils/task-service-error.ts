import { Response, NextFunction } from 'express';
import { sendError } from './response';

const NOT_FOUND = new Set([
  'Task not found',
  'Project not found',
  'Comment not found',
  'Attachment not found',
  'Subtask not found',
  'Department not found in your organization',
  'Assignee not found in your organization',
  'Task status not found in your organization',
  'No task status found. Please create a task status first.',
  'Under Review status not found. Configure a "Under Review" task status.',
  'Completed status not found. Configure a completed task status.',
  'Revision status not found. Configure a task status.',
]);

const BAD_REQUEST = new Set([
  'Cannot submit a completed task for review',
  'Task is already under review',
  'Task is already completed',
  'Task is not submitted for review',
  'Task is already fully approved',
  'Approval workflow is disabled for this organization',
  'Subtasks cannot contain subtasks',
]);

export function handleTaskServiceError(err: unknown, res: Response, next: NextFunction): void {
  const message = err instanceof Error ? err.message : 'Unknown error';

  if (message === 'Forbidden') {
    sendError(res, message, 403);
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
