/**
 * Which design version the asset library shows, and how many files a project has.
 *
 * The library holds one version of each design: its latest approved one. A design that never needs approval shows its
 * latest submitted version. A revision in progress (pending, rejected or changes requested) leaves the approved version
 * in place until a replacement is approved. Drafts and superseded versions never appear. Designs are told apart by
 * their ids, never by file name. The task's review history is not affected by any of this.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { SubtaskScope, openSubtaskSql } from './task-visibility';

/** SQL condition on a "task_deliverable_versions" row aliased "tdv": it is its design's library version. */
export const ASSET_VERSION_SQL = `tdv."id" = (
  SELECT av."id" FROM "task_deliverable_versions" av
  JOIN "task_deliverables" ad ON ad."id" = av."deliverableId"
  WHERE av."deliverableId" = tdv."deliverableId"
    AND (av."approvalStatus" = 'APPROVED' OR (av."approvalStatus" IS NULL AND ad."requiresApproval" = false))
  ORDER BY av."versionNumber" DESC
  LIMIT 1
)`;

export interface FileCounts {
  fileCount: number;
  imageCount: number;
  documentCount: number;
}

/**
 * Who may see which task files: everything (null), or whole projects plus the tasks assigned to them. With `subtasks`,
 * a subtask's files count only for someone who may open it.
 */
export type FileScope = { projectIds: string[]; userId: number; subtasks?: SubtaskScope | null } | null;

const DOCUMENT_TYPES = `('application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown')`;

/**
 * The files each project has in Files & Assets: task attachments, one library version per design, and the project's
 * own files (one per file, however many versions it has). The Projects page and Files & Assets both count with this.
 */
export async function countProjectFiles(
  organizationId: string,
  projectIds: string[],
  scope: FileScope,
): Promise<Map<string, FileCounts>> {
  const counts = new Map<string, FileCounts>(
    projectIds.map((id) => [id, { fileCount: 0, imageCount: 0, documentCount: 0 }]),
  );
  if (projectIds.length === 0) return counts;

  const replacements: Record<string, unknown> = { organizationId, projectIds };
  // Outside their own projects a person only sees the files of tasks assigned to them.
  let taskVisible = 'TRUE';
  if (scope !== null) {
    replacements.scopeUserId = scope.userId;
    taskVisible = 't."assigneeId" = :scopeUserId';
    if (scope.projectIds.length > 0) {
      replacements.scopeProjectIds = scope.projectIds;
      taskVisible = `(t."projectId" IN (:scopeProjectIds) OR ${taskVisible})`;
    }
    if (scope.subtasks) {
      const open = openSubtaskSql('t', scope.subtasks);
      taskVisible = `${taskVisible} AND ${open.sql}`;
      Object.assign(replacements, open.replacements);
    }
  }

  const rows = await sequelize.query<{ projectId: string } & FileCounts>(
    `SELECT "projectId",
            COUNT(*)::int AS "fileCount",
            COUNT(*) FILTER (WHERE "mimeType" LIKE 'image/%')::int AS "imageCount",
            COUNT(*) FILTER (WHERE "mimeType" IN ${DOCUMENT_TYPES})::int AS "documentCount"
       FROM (
         SELECT t."projectId", ta."mimeType"
           FROM "task_attachments" ta
           JOIN "tasks" t ON t."id" = ta."taskId"
          WHERE ta."organizationId" = :organizationId AND t."projectId" IN (:projectIds) AND ${taskVisible}
         UNION ALL
         SELECT t."projectId", tdv."mimeType"
           FROM "task_deliverable_versions" tdv
           JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
           JOIN "tasks" t ON t."id" = td."taskId"
          WHERE tdv."organizationId" = :organizationId AND t."projectId" IN (:projectIds) AND ${taskVisible}
            AND ${ASSET_VERSION_SQL}
         UNION ALL
         SELECT pa."projectId", pa."mimeType"
           FROM "project_attachments" pa
          WHERE pa."organizationId" = :organizationId AND pa."projectId" IN (:projectIds)
            AND pa."versionGroupId" IS NULL
       ) AS "files"
      GROUP BY "projectId"`,
    { replacements, type: QueryTypes.SELECT },
  );
  for (const row of rows) {
    counts.set(row.projectId, {
      fileCount: row.fileCount,
      imageCount: row.imageCount,
      documentCount: row.documentCount,
    });
  }
  return counts;
}

/** The ids of the library versions among a task's designs. */
export async function taskAssetVersionIds(organizationId: string, taskId: string): Promise<string[]> {
  const rows = await sequelize.query<{ id: string }>(
    `SELECT tdv."id" FROM "task_deliverable_versions" tdv
       JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
      WHERE tdv."organizationId" = :organizationId AND td."taskId" = :taskId AND ${ASSET_VERSION_SQL}`,
    { replacements: { organizationId, taskId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
}

/** Tasks that have a library design whose name matches. */
export async function taskIdsWithAssetNamed(organizationId: string, pattern: string): Promise<string[]> {
  const rows = await sequelize.query<{ taskId: string }>(
    `SELECT DISTINCT td."taskId" FROM "task_deliverable_versions" tdv
       JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
      WHERE tdv."organizationId" = :organizationId AND td."name" ILIKE :pattern AND ${ASSET_VERSION_SQL}`,
    { replacements: { organizationId, pattern }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.taskId);
}
