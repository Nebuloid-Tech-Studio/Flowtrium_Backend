import { notifyCommentAdded } from './task-notifications.service';
import { Transaction } from 'sequelize';
import sequelize from '../config/database';
import { TaskComment } from '../models/task-comment.model';
import { User } from '../models/user.model';
import { Role, TaskActivityAction } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { createActivityLog } from './task-activity.service';

const taskAuthorization = new TaskAuthorizationService();

const USER_ATTRS = ['id', 'name', 'email', 'avatar'];

export async function listComments(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  return TaskComment.findAll({
    where: { organizationId, taskId },
    include: [{ model: User, attributes: USER_ATTRS }],
    order: [['createdAt', 'ASC']],
  });
}

export async function addComment(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  comment: string,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canComment(ctx)) {
    throw new Error('Forbidden');
  }

  const saved = await sequelize.transaction(async (tx: Transaction) => {
    const record = await TaskComment.create(
      { organizationId, taskId, userId, comment },
      { transaction: tx },
    );

    await createActivityLog(
      organizationId,
      taskId,
      userId,
      TaskActivityAction.COMMENT_ADDED,
      { commentId: record.id },
      tx,
    );

    return record;
  });
  // Sent only once the comment is saved.
  void notifyCommentAdded(organizationId, taskId, userId, comment);
  return saved;
}

export async function updateComment(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  commentId: string,
  comment: string,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  const record = await TaskComment.findOne({
    where: { id: commentId, taskId, organizationId },
  });
  if (!record) {
    throw new Error('Comment not found');
  }

  const canEdit = taskAuthorization.canEditTask(ctx) || record.userId === userId;
  if (!canEdit) {
    throw new Error('Forbidden');
  }

  return sequelize.transaction(async (tx: Transaction) => {
    await record.update({ comment, editedAt: new Date() }, { transaction: tx });

    await createActivityLog(
      organizationId,
      taskId,
      userId,
      TaskActivityAction.UPDATED,
      { type: 'COMMENT_EDITED', commentId: record.id },
      tx,
    );

    return record;
  });
}

export async function deleteComment(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  commentId: string,
): Promise<void> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  const record = await TaskComment.findOne({
    where: { id: commentId, taskId, organizationId },
  });
  if (!record) {
    throw new Error('Comment not found');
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
      { type: 'COMMENT_DELETED', commentId: record.id },
      tx,
    );

    await record.destroy({ transaction: tx });
  });
}
