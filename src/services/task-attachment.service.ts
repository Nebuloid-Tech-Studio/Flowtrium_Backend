import { Transaction, QueryTypes } from 'sequelize';
import path from 'path';
import sequelize from '../config/database';
import { TaskAttachment } from '../models/task-attachment.model';
import { User } from '../models/user.model';
import { AttachmentType, Role, TaskActivityAction } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { createActivityLog } from './task-activity.service';
import { notifyFileShared } from './task-notifications.service';
import { driveIdOf, getStorageProvider, getOrganizationStorageProvider, generateStorageKey } from './storage.service';
import { GoogleDriveStorageProvider, DriveFileStream } from './google-drive-storage.provider';

const taskAuthorization = new TaskAuthorizationService();

const USER_ATTRS = ['id', 'name', 'email', 'avatar'];

export interface AttachmentUpload {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface LinkAttachmentInput {
  title: string;
  url: string;
}

function withUrl(record: TaskAttachment, taskId?: string): Record<string, unknown> {
  const json = record.toJSON() as any;
  let url = json.url;
  if (!url) {
    if (driveIdOf(json) && taskId) {
      url = `/api/tasks/${taskId}/attachments/${json.id}/download`;
    } else {
      const provider = getStorageProvider();
      url = provider.getPublicUrl ? provider.getPublicUrl(json.storageKey) : null;
    }
  }
  return { ...json, url };
}

export async function listAttachments(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<Array<Record<string, unknown>>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const rows = await TaskAttachment.findAll({
    where: { organizationId, taskId },
    include: [{ model: User, as: 'uploader', attributes: USER_ATTRS }],
    order: [['createdAt', 'DESC']],
  });

  return rows.map((row) => withUrl(row, taskId));
}

export async function addAttachment(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  file: AttachmentUpload,
  attachmentType: AttachmentType = AttachmentType.FILE,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canUpload(ctx)) {
    throw new Error('Forbidden');
  }

  const storageKey = generateStorageKey(file.originalname);
  const provider = await getOrganizationStorageProvider(organizationId);

  let taskContext: { taskId: string; taskTitle: string; projectId: string; projectName: string; orgName: string } | undefined;
  if (ctx.task) {
    const orgResult = await sequelize.query<{ companyName: string }>(
      `SELECT "companyName" FROM "organization_settings" WHERE "id" = :orgId`,
      { replacements: { orgId: organizationId }, type: QueryTypes.SELECT },
    );
    taskContext = {
      taskId,
      taskTitle: ctx.task.title,
      projectId: ctx.task.projectId,
      projectName: ctx.project?.name ?? 'Project',
      orgName: orgResult[0]?.companyName ?? 'Organization',
    };
  }

  let driveFileId: string | null = null;
  if ('saveAndReturnKey' in provider) {
    driveFileId = await (provider as any).saveAndReturnKey({
      originalName: file.originalname,
      fileName: path.basename(storageKey),
      storageKey,
      mimeType: file.mimetype,
      fileSize: file.size,
      buffer: file.buffer,
      taskContext,
    });
  } else {
    await provider.save({
      originalName: file.originalname,
      fileName: path.basename(storageKey),
      storageKey,
      mimeType: file.mimetype,
      fileSize: file.size,
      buffer: file.buffer,
    });
  }

  try {
    const saved = await sequelize.transaction(async (tx: Transaction) => {
      const record = await TaskAttachment.create(
        {
          organizationId,
          taskId,
          originalName: file.originalname,
          fileName: path.basename(storageKey),
          storageKey: driveFileId || storageKey,
          mimeType: file.mimetype,
          fileSize: file.size,
          uploadedBy: userId,
          attachmentType,
          driveFileId,
        },
        { transaction: tx },
      );

      await createActivityLog(
        organizationId,
        taskId,
        userId,
        TaskActivityAction.ATTACHMENT_UPLOADED,
        { attachmentId: record.id, originalName: record.originalName, storageKey, attachmentType },
        tx,
      );

      return withUrl(record, taskId);
    });
    void notifyFileShared(organizationId, userId, file.originalname, { taskId });
    return saved;
  } catch (dbError) {
    if (driveFileId) {
      try {
        await provider.remove(driveFileId);
      } catch {
        // Cleanup failure is logged but does not mask the original DB error
      }
    }
    throw dbError;
  }
}

export async function addLinkAttachment(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  input: LinkAttachmentInput,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canUpload(ctx)) {
    throw new Error('Forbidden');
  }

  const saved = await sequelize.transaction(async (tx: Transaction) => {
    const record = await TaskAttachment.create(
      {
        organizationId,
        taskId,
        originalName: input.title.trim(),
        fileName: null,
        storageKey: null,
        mimeType: null,
        fileSize: null,
        url: input.url.trim(),
        uploadedBy: userId,
        attachmentType: AttachmentType.LINK,
      },
      { transaction: tx },
    );

    await createActivityLog(
      organizationId,
      taskId,
      userId,
      TaskActivityAction.ATTACHMENT_UPLOADED,
      { attachmentId: record.id, originalName: record.originalName, url: record.url, attachmentType: AttachmentType.LINK },
      tx,
    );

    return withUrl(record, taskId);
  });
  void notifyFileShared(organizationId, userId, input.title.trim(), { taskId });
  return saved;
}

export async function deleteAttachment(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  attachmentId: string,
): Promise<void> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  const record = await TaskAttachment.findOne({
    where: { id: attachmentId, taskId, organizationId },
  });
  if (!record) {
    throw new Error('Attachment not found');
  }

  const canDelete = taskAuthorization.canUpload(ctx) || record.uploadedBy === userId;
  if (!canDelete) {
    throw new Error('Forbidden');
  }

  if (record.storageKey) {
    const provider = await getOrganizationStorageProvider(organizationId);
    await provider.remove(record.storageKey);
  }
  await record.destroy();
}

export async function downloadAttachment(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  attachmentId: string,
): Promise<{ stream: import('stream').Readable; mimeType: string; fileName: string } | { filePath: string }> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  const record = await TaskAttachment.findOne({
    where: { id: attachmentId, taskId, organizationId },
  });
  if (!record) {
    throw new Error('Attachment not found');
  }

  const driveId = driveIdOf(record);
  if (driveId) {
    const provider = await getOrganizationStorageProvider(organizationId);
    if (provider instanceof GoogleDriveStorageProvider) {
      return provider.getFileStream(driveId);
    }
  }

  if (record.storageKey) {
    const provider = await getOrganizationStorageProvider(organizationId);
    if ('rootDir' in provider) {
      const path = await import('path');
      return { filePath: path.join((provider as any).rootDir, record.storageKey) };
    }
  }

  throw new Error('File not available for download');
}
