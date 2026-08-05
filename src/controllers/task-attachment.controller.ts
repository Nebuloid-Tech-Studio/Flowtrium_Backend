import { Response, NextFunction } from 'express';
import * as taskAttachmentService from '../services/task-attachment.service';
import { sendSuccess, sendError } from '../utils/response';
import { handleTaskServiceError } from '../utils/task-service-error';
import { AuthRequest } from '../types';

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const attachments = await taskAttachmentService.listAttachments(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, attachments, 'Attachments fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.file) {
      sendError(res, 'File is required', 422);
      return;
    }

    const attachment = await taskAttachmentService.addAttachment(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.file,
    );
    sendSuccess(res, attachment, 'Attachment uploaded successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await taskAttachmentService.deleteAttachment(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.attachmentId as string,
    );
    sendSuccess(res, null, 'Attachment deleted successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}
