/**
 * The Projects page cards, counted in the database across every project the viewer may open, whatever page or filter
 * the list is showing. The projects are the same ones the list would show them.
 *
 * Pending approvals counts what the dashboard counts: each task or subtask under review, plus each submitted design
 * still awaiting a decision on a task that is not under review. Drafts are never counted, nor is work on completed
 * tasks or in completed or archived projects, which nobody can decide. Staff count only tasks they may open.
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
  pendingApprovals: number;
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

async function countPendingApprovals(
  organizationId: string,
  projectIds: string[],
  staffUserId: number | null,
): Promise<number> {
  if (projectIds.length === 0) return 0;
  // The same rule as opening a task: project members see top-level tasks; a subtask needs a part in it.
  const visible =
    staffUserId === null
      ? 'TRUE'
      : `(t."assigneeId" = :staffUserId OR t."assignedBy" = :staffUserId
          OR EXISTS (SELECT 1 FROM "task_members" tm WHERE tm."taskId" = t."id" AND tm."userId" = :staffUserId)
          OR (t."parentTaskId" IS NULL AND EXISTS (
                SELECT 1 FROM "project_members" pm
                 WHERE pm."projectId" = t."projectId" AND pm."userId" = :staffUserId)))`;

  const rows = await sequelize.query<{ total: number }>(
    `SELECT (
       (SELECT COUNT(*) FROM "tasks" t
          JOIN "task_statuses" s ON s."id" = t."statusId"
         WHERE t."organizationId" = :organizationId AND t."projectId" IN (:projectIds)
           AND lower(s."name") = 'under review' AND s."isCompleted" = false AND ${visible})
       +
       (SELECT COUNT(*) FROM "task_deliverables" d
          JOIN "tasks" t ON t."id" = d."taskId"
          JOIN "task_statuses" s ON s."id" = t."statusId"
         WHERE d."organizationId" = :organizationId AND t."projectId" IN (:projectIds)
           AND d."requiresApproval" = true AND d."approvalStatus" = 'PENDING_APPROVAL'
           AND lower(s."name") <> 'under review' AND s."isCompleted" = false AND ${visible})
     )::int AS "total"`,
    { replacements: { organizationId, projectIds, staffUserId }, type: QueryTypes.SELECT },
  );
  return rows[0]?.total ?? 0;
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
  const isStaff = role !== RoleEnum.OWNER && role !== RoleEnum.MANAGER;

  return {
    ...summarizeProjects(rows, await organizationToday(organizationId)),
    tabs: lifecycleCounts(rows),
    pendingApprovals: await countPendingApprovals(organizationId, openIds, isStaff ? userId : null),
  };
}
