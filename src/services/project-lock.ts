/**
 * Keeps new or reopened work out of a project that is being completed.
 *
 * Completing a project holds its row FOR UPDATE while it checks for open work. Anything that adds open work (creating a
 * task or subtask, or reopening one) takes the row FOR SHARE first, in the same transaction as its change, and reads the
 * status under that lock. So either the work is saved first and the completion sees it, or the completion commits first
 * and the work is refused. Many creations can hold the shared lock together.
 *
 * Lock order is always the project, then tasks, the same order completion uses, so the two cannot deadlock.
 */
import { Transaction } from 'sequelize';
import { Project } from '../models/project.model';
import { ProjectStatus as ProjectStatusEnum } from '../types';
import { PROJECT_COMPLETED_LOCKED } from './task-status-rules';

export async function lockOpenProject(
  organizationId: string,
  projectId: string,
  transaction: Transaction,
): Promise<void> {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['id', 'status'],
    transaction,
    lock: transaction.LOCK.SHARE,
  });
  if (!project) {
    throw new Error('Project not found');
  }
  if (project.status === ProjectStatusEnum.COMPLETED) {
    throw new Error(PROJECT_COMPLETED_LOCKED);
  }
}
