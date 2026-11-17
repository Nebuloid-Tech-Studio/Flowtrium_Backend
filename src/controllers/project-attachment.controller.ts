import { Response, NextFunction } from 'express';
import * as projectAttachmentService from '../services/project-attachment.service';
import { sendSuccess, sendError } from '../utils/response';
import { handleTaskServiceError } from '../utils/task-service-error';
import { sanitizeDownloadFilename } from '../utils/sanitize-filename';
import { AuthRequest } from '../types';

// Routes name the project `:id`, a file `:attachmentId` and a folder `:folderId`.
function who(req: AuthRequest) {
  return [req.user!.role, req.user!.userId, req.user!.orgId, req.params.id as string] as const;
}

/** A folder id from a form or JSON body; empty or "root" means the top level. */
function folderIdFrom(value: unknown): string | null {
  return typeof value === 'string' && value && value !== 'root' ? value : null;
}

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const attachments = await projectAttachmentService.listProjectAttachments(...who(req));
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
    const attachment = await projectAttachmentService.addProjectAttachment(
      ...who(req),
      req.file,
      folderIdFrom(req.body?.folderId),
    );
    sendSuccess(res, attachment, 'Attachment uploaded successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await projectAttachmentService.deleteProjectAttachment(...who(req), req.params.attachmentId as string);
    sendSuccess(res, null, 'Attachment deleted successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function download(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const isPreview = req.query.preview !== undefined;
    const result = await projectAttachmentService.downloadProjectAttachment(...who(req), req.params.attachmentId as string);

    if ('stream' in result) {
      const safeName = sanitizeDownloadFilename(result.fileName);
      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Content-Disposition', isPreview ? `inline; filename="${safeName}"` : `attachment; filename="${safeName}"`);
      result.stream.on('error', () => {
        if (!res.headersSent) sendError(res, 'Stream error during download', 500);
        else res.destroy();
      });
      result.stream.pipe(res);
    } else if ('filePath' in result) {
      res.sendFile(result.filePath);
    } else {
      sendError(res, 'File not available for download', 404);
    }
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

// ---------- Files & Assets: folders, versions, moving ----------

export async function listFiles(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    sendSuccess(res, await projectAttachmentService.listProjectFiles(...who(req)), 'Project files fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function listVersions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const versions = await projectAttachmentService.listFileVersions(...who(req), req.params.attachmentId as string);
    sendSuccess(res, versions, 'Versions fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function uploadVersion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.file) {
      sendError(res, 'File is required', 422);
      return;
    }
    const version = await projectAttachmentService.uploadFileVersion(...who(req), req.params.attachmentId as string, req.file);
    sendSuccess(res, version, 'New version uploaded successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function move(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const moved = await projectAttachmentService.moveProjectFile(
      ...who(req),
      req.params.attachmentId as string,
      folderIdFrom(req.body?.folderId),
    );
    sendSuccess(res, moved, 'File moved successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function createFolder(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const folder = await projectAttachmentService.createFolder(...who(req), req.body?.name);
    sendSuccess(res, folder, 'Folder created successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function renameFolder(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const folder = await projectAttachmentService.renameFolder(...who(req), req.params.folderId as string, req.body?.name);
    sendSuccess(res, folder, 'Folder renamed successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function deleteFolder(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await projectAttachmentService.deleteFolder(...who(req), req.params.folderId as string);
    sendSuccess(res, result, 'Folder deleted successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}
