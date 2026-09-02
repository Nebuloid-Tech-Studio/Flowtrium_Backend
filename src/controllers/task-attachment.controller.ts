import { Response, NextFunction } from 'express';
import * as taskAttachmentService from '../services/task-attachment.service';
import { sendSuccess, sendError } from '../utils/response';
import { handleTaskServiceError } from '../utils/task-service-error';
import { sanitizeDownloadFilename } from '../utils/sanitize-filename';
import { AuthRequest, AttachmentType } from '../types';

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

    const rawType = req.body?.attachmentType;
    const attachmentType: AttachmentType =
      rawType && Object.values(AttachmentType).includes(rawType)
        ? rawType
        : AttachmentType.FILE;

    const attachment = await taskAttachmentService.addAttachment(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.file,
      attachmentType,
    );
    sendSuccess(res, attachment, 'Attachment uploaded successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function createLink(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const attachment = await taskAttachmentService.addLinkAttachment(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      { title: req.body.title as string, url: req.body.url as string },
    );
    sendSuccess(res, attachment, 'Link attachment created successfully', 201);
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

export async function download(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const isPreview = req.query.preview !== undefined;

    console.log('[AttachmentDownload] request received:', JSON.stringify({
      taskId: req.params.taskId,
      attachmentId: req.params.attachmentId,
      isPreview,
      userId: req.user!.userId,
      orgId: req.user!.orgId,
    }));

    const result = await taskAttachmentService.downloadAttachment(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.attachmentId as string,
    );

    if ('stream' in result) {
      const safeName = sanitizeDownloadFilename(result.fileName);
      console.log('[AttachmentDownload] streaming drive file:', JSON.stringify({
        mimeType: result.mimeType,
        fileName: safeName,
        disposition: isPreview ? 'inline' : 'attachment',
      }));
      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Content-Disposition', isPreview ? `inline; filename="${safeName}"` : `attachment; filename="${safeName}"`);
      result.stream.on('error', (err) => {
        console.error('[AttachmentDownload] stream error:', err.message);
        if (!res.headersSent) {
          sendError(res, 'Stream error during download', 500);
        } else {
          res.destroy();
        }
      });
      result.stream.pipe(res);
    } else if ('filePath' in result) {
      console.log('[AttachmentDownload] serving local file:', result.filePath);
      res.sendFile(result.filePath);
    } else {
      console.error('[AttachmentDownload] file not available');
      sendError(res, 'File not available for download', 404);
    }
  } catch (err) {
    console.error('[AttachmentDownload] error:', (err as Error).message);
    handleTaskServiceError(err, res, next);
  }
}
