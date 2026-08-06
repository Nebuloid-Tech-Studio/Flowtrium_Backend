import { Transaction } from 'sequelize';
import path from 'path';
import sequelize from '../config/database';
import { TaskAttachment } from '../models/task-attachment.model';
import { User } from '../models/user.model';
import { AttachmentType, Role, TaskActivityAction } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { createActivityLog } from './task-activity.service';
import { getStorageProvider, generateStorageKey } from './storage.service';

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

function withUrl(record: TaskAttachment): Record<string, unknown> {
  const json = record.toJSON() as any;
  const provider = getStorageProvider();
  const url = json.url || (provider.getPublicUrl ? provider.getPublicUrl(json.storageKey) : null);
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

  return rows.map((row) => withUrl(row));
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
  const provider = getStorageProvider();

  await provider.save({
    originalName: file.originalname,
    fileName: path.basename(storageKey),
    storageKey,
    mimeType: file.mimetype,
    fileSize: file.size,
    buffer: file.buffer,
  });

  return sequelize.transaction(async (tx: Transaction) => {
    const record = await TaskAttachment.create(
      {
        organizationId,
        taskId,
        originalName: file.originalname,
        fileName: path.basename(storageKey),
        storageKey,
        mimeType: file.mimetype,
        fileSize: file.size,
        uploadedBy: userId,
        attachmentType,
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

    return withUrl(record);
  });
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

  return sequelize.transaction(async (tx: Transaction) => {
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

    return withUrl(record);
  });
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
    await getStorageProvider().remove(record.storageKey);
  }
  await record.destroy();
}
