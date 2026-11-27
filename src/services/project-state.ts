/**
 * Reads a stored project's lifecycle. A project is completed when its status is COMPLETED or its custom status is marked
 * completed, the same classification the Projects page counts with, so a custom status cannot leave it open to new work.
 */
import { Op, Transaction, WhereOptions } from 'sequelize';
import { ProjectStatus } from '../models/project-status.model';
import { ProjectStatus as ProjectStatusEnum } from '../types';
import { ProjectLifecycle, isArchived, isFinished, lifecycleOf } from './project-summary-rules';

export interface StoredProject {
  status?: string | null;
  statusId?: string | null;
  archivedAt?: Date | null;
}

export interface ProjectState {
  lifecycle: ProjectLifecycle;
  completed: boolean;
  archived: boolean;
}

/** The organization's custom statuses that mean "completed". */
export async function completedStatusIds(organizationId: string, transaction?: Transaction): Promise<Set<string>> {
  const rows = await ProjectStatus.findAll({
    where: { organizationId, isCompleted: true },
    attributes: ['id'],
    transaction,
  });
  return new Set(rows.map((row) => row.id));
}

export function projectStateFrom(project: StoredProject, completedIds: Set<string>): ProjectState {
  const facts = {
    status: project.status ?? '',
    customCompleted: !!project.statusId && completedIds.has(project.statusId),
    archived: !!project.archivedAt,
  };
  return { lifecycle: lifecycleOf(facts), completed: isFinished(facts), archived: isArchived(facts) };
}

export async function projectStateOf(
  organizationId: string,
  project: StoredProject,
  transaction?: Transaction,
): Promise<ProjectState> {
  // Without a custom status there is nothing to look up.
  const completedIds = project.statusId
    ? await completedStatusIds(organizationId, transaction)
    : new Set<string>();
  return projectStateFrom(project, completedIds);
}

/** The list filter for one tab. It must select exactly what `lifecycleOf` puts there. */
export function lifecycleWhere(lifecycle: ProjectLifecycle, completedIds: Set<string>): WhereOptions {
  const ids = [...completedIds];
  const archived = { [Op.or]: [{ archivedAt: { [Op.ne]: null } }, { status: ProjectStatusEnum.ARCHIVED }] };
  if (lifecycle === 'archived') return archived;

  const notArchived = [
    { archivedAt: null },
    { [Op.or]: [{ status: null }, { status: { [Op.ne]: ProjectStatusEnum.ARCHIVED } }] },
  ];
  if (lifecycle === 'completed') {
    return {
      [Op.and]: [
        ...notArchived,
        { [Op.or]: [{ status: ProjectStatusEnum.COMPLETED }, { statusId: { [Op.in]: ids } }] },
      ],
    };
  }
  return {
    [Op.and]: [
      ...notArchived,
      { [Op.or]: [{ status: null }, { status: { [Op.ne]: ProjectStatusEnum.COMPLETED } }] },
      // "statusId" is required on every project, so NOT IN cannot lose rows to NULL.
      ...(ids.length > 0 ? [{ statusId: { [Op.notIn]: ids } }] : []),
    ],
  };
}
