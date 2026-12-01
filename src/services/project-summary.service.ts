/**
 * The Projects page cards, counted in the database across every project the viewer may open, whatever page or filter
 * the list is showing. The projects are the same ones the list would show them.
 *
 * Task reviews and design approvals are counted apart. `pendingApprovals` is each task or subtask under review in the
 * listed projects that are still open; staff count only tasks they may open. `designsAwaitingMyReview` is the Approvals
 * page's "Awaiting my review", which is about the viewer and not limited to the listed projects.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { OrganizationSetting } from '../models/organization.model';
import { Role as RoleEnum } from '../types';
import { managedOrCoManagedProjectIds } from './project-co-manager.service';
import {
  ProjectCounts,
  ProjectLifecycle,
  SummaryProject,
  lifecycleCounts,
  lifecycleOf,
  summarizeProjects,
} from './project-summary-rules';

export interface ProjectSummary extends ProjectCounts {
  /** Task and subtask reviews. */
  pendingApprovals: number;
  designsAwaitingMyReview: number;
  /** How many projects each tab of the Projects page holds. */
  tabs: Record<ProjectLifecycle, number>;
}

/** "Today" as the organization sees it; deadlines are plain dates. */
async function organizationToday(organizationId: string): Promise<string> {
  const organization = await OrganizationSetting.findByPk(organizationId, { attributes: ['timezone'] });
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: organization?.timezone || 'Asia/Kolkata' }).format(
      new Date(),
    );
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Task reviews this viewer may decide now, in the listed projects: the same obligations the sidebar and the Approvals page
 * count (approval-obligations), not every task that is merely under review.
 */
async function countPendingApprovals(
  role: RoleEnum,
  userId: number,
  organizationId: string,
  projectIds: string[],
): Promise<number> {
  if (projectIds.length === 0) return 0;
  const { cachedReviewObligations } = await import('./approval-obligations');
  const review = await cachedReviewObligations(role, userId, organizationId);
  const listed = new Set(projectIds);
  return review.taskReviewItems.filter((item) => !!item.projectId && listed.has(item.projectId)).length;
}

/**
 * `listedProjectIds` is the viewer's scope as the project list applies it: null for the Owner, otherwise the ids.
 */
export async function projectSummary(
  role: RoleEnum,
  userId: number,
  organizationId: string,
  staffProjects: (organizationId: string, userId: number) => Promise<string[]>,
): Promise<ProjectSummary> {
  let listedProjectIds: string[] | null = null;
  if (role === RoleEnum.MANAGER) {
    listedProjectIds = await managedOrCoManagedProjectIds(organizationId, userId);
  } else if (role !== RoleEnum.OWNER) {
    listedProjectIds = await staffProjects(organizationId, userId);
  }

  const rows =
    listedProjectIds !== null && listedProjectIds.length === 0
      ? []
      : await sequelize.query<SummaryProject & { id: string }>(
          `SELECT p."id", p."status"::text AS "status",
                  COALESCE(ps."isCompleted", false) AS "customCompleted",
                  (p."archivedAt" IS NOT NULL) AS "archived",
                  COALESCE(p."deadline"::text, p."endDate"::text) AS "dueDate"
             FROM "projects" p
             LEFT JOIN "project_statuses" ps ON ps."id" = p."statusId"
            WHERE p."organizationId" = :organizationId AND p."deletedAt" IS NULL
              ${listedProjectIds === null ? '' : 'AND p."id" IN (:projectIds)'}`,
          { replacements: { organizationId, projectIds: listedProjectIds }, type: QueryTypes.SELECT },
        );

  const openIds = rows.filter((p) => lifecycleOf(p) === 'ongoing').map((p) => p.id);

  return {
    ...summarizeProjects(rows, await organizationToday(organizationId)),
    tabs: lifecycleCounts(rows),
    pendingApprovals: await countPendingApprovals(role, userId, organizationId, openIds),
    designsAwaitingMyReview: (
      await (await import('./approvals.service')).designsAwaitingReview(role, userId, organizationId)
    ).total,
  };
}
