import { Transaction } from 'sequelize';
import sequelize from '../config/database';
import { notifyDesignComment } from './task-notifications.service';
import { DRAFT_NOT_ANNOTATABLE, loadVisibleVersion } from './task-deliverable.service';
import { isDraft } from './design-visibility';
import { ownContribution } from './contribution-access';
import { DeliverableVersionAnnotation } from '../models/task-deliverable-annotation.model';
import { User } from '../models/user.model';
import { Role, TaskActivityAction } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { createActivityLog } from './task-activity.service';

const taskAuthorization = new TaskAuthorizationService();

const USER_ATTRS = ['id', 'name', 'email', 'avatar'];

export interface AnnotationInput {
  x: unknown;
  y: unknown;
  comment: string;
}

function toAnnotationJson(annotation: DeliverableVersionAnnotation): Record<string, unknown> {
  const j = annotation.toJSON() as any;
  const user = j.user
    ? {
        id: j.user.id,
        name: j.user.name,
        email: j.user.email,
        avatar: j.user.avatar,
      }
    : null;
  return {
    id: j.id,
    versionId: j.versionId,
    userId: j.userId,
    user,
    x: j.x,
    y: j.y,
    comment: j.comment,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
}

function parseCoordinate(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  return num;
}

export async function listAnnotations(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
): Promise<Array<Record<string, unknown>>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (taskAuthorization.canViewTask(ctx)) {
    await loadVisibleVersion(ctx, taskId, deliverableId, versionId);
  } else if (!(await ownContribution(ctx, taskId, deliverableId, versionId))) {
    throw new Error('Forbidden');
  }

  const rows = await DeliverableVersionAnnotation.findAll({
    where: { organizationId, versionId },
    include: [{ model: User, attributes: USER_ATTRS }],
    order: [['createdAt', 'ASC']],
  });

  return rows.map(toAnnotationJson);
}

export async function createAnnotation(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
  input: AnnotationInput,
): Promise<Record<string, unknown>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canComment(ctx)) {
    throw new Error('Forbidden');
  }

  const x = parseCoordinate(input.x);
  const y = parseCoordinate(input.y);
  if (!Number.isFinite(x) || x < 0 || x > 1) {
    throw new Error('x must be between 0 and 1');
  }
  if (!Number.isFinite(y) || y < 0 || y > 1) {
    throw new Error('y must be between 0 and 1');
  }
  const comment = String(input.comment || '').trim();
  if (!comment) {
    throw new Error('Comment cannot be empty');
  }
  if (comment.length > 2000) {
    throw new Error('Comment must be at most 2000 characters');
  }

  // A comment would be written to the task history, which would reveal the draft.
  const version = await loadVisibleVersion(ctx, taskId, deliverableId, versionId);
  if (isDraft(version)) {
    throw new Error(DRAFT_NOT_ANNOTATABLE);
  }

  const annotation = await sequelize.transaction(async (tx: Transaction) => {
    const record = await DeliverableVersionAnnotation.create(
      {
        organizationId,
        versionId,
        userId,
        x,
        y,
        comment,
      },
      { transaction: tx },
    );

    await createActivityLog(
      organizationId,
      taskId,
      userId,
      TaskActivityAction.DELIVERABLE_ANNOTATION_CREATED,
      {
        deliverableId,
        versionId,
        annotationId: record.id,
        x,
        y,
      },
      tx,
    );

    const loaded = await DeliverableVersionAnnotation.findOne({
      where: { id: record.id, organizationId },
      include: [{ model: User, attributes: USER_ATTRS }],
      transaction: tx,
    });
    if (!loaded) {
      throw new Error('Annotation not found');
    }
    return loaded;
  });
  // Sent only once the comment is saved. It carries neither the comment nor the file name.
  void notifyDesignComment(organizationId, taskId, userId, version.uploadedBy);
  return toAnnotationJson(annotation);
}

export async function deleteAnnotation(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  deliverableId: string,
  versionId: string,
  annotationId: string,
): Promise<void> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  await loadVisibleVersion(ctx, taskId, deliverableId, versionId);

  const record = await DeliverableVersionAnnotation.findOne({
    where: { id: annotationId, versionId, organizationId },
  });
  if (!record) {
    throw new Error('Annotation not found');
  }

  const canDelete = taskAuthorization.canEditTask(ctx) || record.userId === userId;
  if (!canDelete) {
    throw new Error('Forbidden');
  }

  await sequelize.transaction(async (tx: Transaction) => {
    await createActivityLog(
      organizationId,
      taskId,
      userId,
      TaskActivityAction.UPDATED,
      {
        type: 'DELIVERABLE_ANNOTATION_DELETED',
        deliverableId,
        versionId,
        annotationId: record.id,
      },
      tx,
    );

    await record.destroy({ transaction: tx });
  });
}