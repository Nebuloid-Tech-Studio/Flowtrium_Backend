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
import { projectStateOf } from './project-state';
import { PROJECT_ARCHIVED_DECISIONS, PROJECT_ARCHIVED_LOCKED, PROJECT_COMPLETED_LOCKED } from './task-status-rules';

export async function lockOpenProject(
  organizationId: string,
  projectId: string,
  transaction: Transaction,
  /** An archived project takes no new tasks or subtasks, and no approval decisions. */
  options: { newTask?: boolean; decision?: boolean } = {},
): Promise<void> {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['id', 'status', 'statusId', 'archivedAt'],
    transaction,
    lock: transaction.LOCK.SHARE,
  });
  if (!project) {
    throw new Error('Project not found');
  }
  // Read after the lock, and separately: a row lock cannot cover the nullable side of a join.
  const state = await projectStateOf(organizationId, project, transaction);
  if (state.completed) {
    throw new Error(PROJECT_COMPLETED_LOCKED);
  }
  if (options.newTask && state.archived) {
    throw new Error(PROJECT_ARCHIVED_LOCKED);
  }
  if (options.decision && state.archived) {
    throw new Error(PROJECT_ARCHIVED_DECISIONS);
  }
}
