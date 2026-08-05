import { Response, NextFunction } from 'express';
import * as taskCommentService from '../services/task-comment.service';
import { sendSuccess } from '../utils/response';
import { handleTaskServiceError } from '../utils/task-service-error';
import { AuthRequest } from '../types';

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const comments = await taskCommentService.listComments(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, comments, 'Comments fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const comment = await taskCommentService.addComment(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.body.comment as string,
    );
    sendSuccess(res, comment, 'Comment added successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const comment = await taskCommentService.updateComment(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.commentId as string,
      req.body.comment as string,
    );
    sendSuccess(res, comment, 'Comment updated successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await taskCommentService.deleteComment(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.commentId as string,
    );
    sendSuccess(res, null, 'Comment deleted successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}
