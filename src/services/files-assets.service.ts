import { driveIdOf } from './storage.service';
import { isPrivateKey } from './design-storage';
import { QueryTypes, Op } from 'sequelize';
import sequelize from '../config/database';
import { TaskAttachment } from '../models/task-attachment.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import { ProjectStatus } from '../models/project-status.model';
import { TaskStatus } from '../models/task-status.model';
import { User } from '../models/user.model';

/** Unsubmitted design drafts never appear in File & Assets, not in lists, searches or counts. */
const PUBLISHED_VERSION_SQL = `tdv."approvalStatus" IS DISTINCT FROM 'DRAFT'`;

export type FileCategory = 'image' | 'document' | 'spreadsheet' | 'other';

export interface FilesAssetsQuery {
  page?: number;
  limit?: number;
  search?: string;
  type?: FileCategory | 'all';
  projectId?: string;
  sortBy?: 'createdAt' | 'originalName' | 'fileSize';
  sortOrder?: 'ASC' | 'DESC';
  status?: string;
}

function classifyMime(mimeType: string | null): FileCategory {
  if (!mimeType) return 'other';
  if (mimeType.startsWith('image/')) return 'image';
  if (
    mimeType === 'application/pdf' ||
    mimeType === 'application/msword' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mimeType === 'text/plain' ||
    mimeType === 'text/markdown'
  ) return 'document';
  if (
    mimeType === 'application/vnd.ms-excel' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mimeType === 'text/csv'
  ) return 'spreadsheet';
  return 'other';
}

/**
 * Whose files a person may see, following the same rule as the task list: `null` means every
 * project in the organization; otherwise every task in the listed projects, plus any task
 * assigned to that person in other projects.
 */
export type ProjectScope = { projectIds: string[]; userId: number } | null;

function seesWholeProject(scope: ProjectScope, projectId: string): boolean {
  return scope === null || scope.projectIds.includes(projectId);
}

export async function listFilesAssets(
  organizationId: string,
  query: FilesAssetsQuery,
  scope: ProjectScope = null,
): Promise<{
  data: Array<Record<string, unknown>>;
  pagination: { page: number; limit: number; total: number; totalPages: number };
  summary: { total: number; images: number; documents: number; spreadsheets: number; other: number };
  projects: Array<{ id: string; name: string; fileCount: number }>;
  organizationName: string;
}> {
  const page = query.page || 1;
  const limit = query.limit || 12;
  const offset = (page - 1) * limit;

  console.log('[FilesAssets] request', { organizationId, query });

  // Get organization name
  const orgResult = await sequelize.query<{ companyName: string }>(
    `SELECT "companyName" FROM "organization_settings" WHERE "id" = :orgId`,
    { replacements: { orgId: organizationId }, type: QueryTypes.SELECT }
  );
  const organizationName = orgResult[0]?.companyName || 'Unknown Organization';
  console.log('[FilesAssets] organizationName', organizationName);

  // Step 1: Collect matching task IDs from search across task titles and project names
  let matchingTaskIds: string[] | null = null;
  if (query.search) {
    const searchTerm = `%${query.search}%`;

    const matchingTasks = await Task.findAll({
      attributes: ['id'],
      where: {
        organizationId,
        [Op.or]: [
          { title: { [Op.iLike]: searchTerm } },
          sequelize.literal(` EXISTS (
            SELECT 1 FROM "projects" "p2"
            WHERE "p2"."id" = "Task"."projectId"
            AND "p2"."name" ILIKE :search
          )`),
        ],
      },
      replacements: { search: searchTerm },
      raw: true,
    });

    const deliverableTaskIds = await TaskDeliverable.findAll({
      attributes: ['taskId'],
      // A design that was never submitted must not make its task match a search.
      where: { organizationId, name: { [Op.iLike]: searchTerm }, latestVersionNumber: { [Op.ne]: null } },
      raw: true,
    });

    const allTaskIds = new Set<string>();
    for (const t of matchingTasks) {
      allTaskIds.add((t as any).id);
    }
    for (const d of deliverableTaskIds) {
      allTaskIds.add(d.taskId);
    }

    matchingTaskIds = Array.from(allTaskIds);
    if (matchingTaskIds.length === 0) {
      console.log('[FilesAssets] no matching tasks for search');
      return {
        data: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
        summary: { total: 0, images: 0, documents: 0, spreadsheets: 0, other: 0 },
        projects: [],
        organizationName,
      };
    }
  }

  // Step 2: Build WHERE clauses for each source table
  // A deleted project is only hidden in the database, so its files are left out explicitly.
  const attWhere: string[] = ['ta."organizationId" = :orgId', 'p."deletedAt" IS NULL'];
  const verWhere: string[] = ['tdv."organizationId" = :orgId', 'p."deletedAt" IS NULL', PUBLISHED_VERSION_SQL];
  const replacements: Record<string, unknown> = { orgId: organizationId };

  if (matchingTaskIds) {
    // Sequelize expands an array into a comma-separated list, which fits IN (...) but not ANY(...).
    attWhere.push(`ta."taskId" IN (:taskIds)`);
    verWhere.push(`td."taskId" IN (:taskIds)`);
    replacements.taskIds = matchingTaskIds;
  }

  if (scope !== null) {
    replacements.scopeUserId = scope.userId;
    let visible = `t."assigneeId" = :scopeUserId`;
    if (scope.projectIds.length > 0) {
      visible = `(t."projectId" IN (:scopeProjectIds) OR ${visible})`;
      replacements.scopeProjectIds = scope.projectIds;
    }
    attWhere.push(visible);
    verWhere.push(visible);
  }

  if (query.projectId) {
    attWhere.push(`t."projectId" = :projectId`);
    verWhere.push(`t."projectId" = :projectId`);
    replacements.projectId = query.projectId;
  }

  if (query.status && query.status !== 'all') {
    attWhere.push(`p."status" = :status`);
    verWhere.push(`p."status" = :status`);
    replacements.status = query.status;
  }

  // Apply type filter at SQL level using mimeType
  if (query.type && query.type !== 'all') {
    switch (query.type) {
      case 'image':
        attWhere.push(`ta."mimeType" LIKE 'image/%'`);
        verWhere.push(`tdv."mimeType" LIKE 'image/%'`);
        break;
      case 'document':
        attWhere.push(`ta."mimeType" IN ('application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown')`);
        verWhere.push(`tdv."mimeType" IN ('application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown')`);
        break;
      case 'spreadsheet':
        attWhere.push(`ta."mimeType" IN ('application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv')`);
        verWhere.push(`tdv."mimeType" IN ('application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv')`);
        break;
    }
  }

  const attWhereClause = attWhere.join(' AND ');
  const verWhereClause = verWhere.join(' AND ');

  console.log('[FilesAssets] where clauses', { attWhereClause, verWhereClause });

  // Step 3: Determine sort order
  const sortField = query.sortBy || 'createdAt';
  const sortOrder = query.sortOrder || 'DESC';

  let orderClause: string;
  switch (sortField) {
    case 'originalName':
      orderClause = `"originalName" ${sortOrder}`;
      break;
    case 'fileSize':
      orderClause = `"fileSize" ${sortOrder === 'DESC' ? 'DESC' : 'ASC'} NULLS LAST`;
      break;
    default:
      orderClause = `"createdAt" ${sortOrder}`;
  }

  // Step 4: Build the UNION ALL query
  const combinedQuery = `
    (
      SELECT
        ta."id",
        'attachment'::text AS "source",
        ta."originalName",
        ta."fileName",
        ta."mimeType",
        ta."fileSize",
        ta."storageKey",
        ta."driveFileId",
        ta."url",
        ta."taskId",
        t."title" AS "taskTitle",
        t."projectId",
        p."name" AS "projectName",
        o."companyName" AS "organizationName",
        ta."uploadedBy",
        COALESCE(u."firstName" || ' ' || u."lastName", u."name", 'Unknown') AS "uploaderName",
        u."email" AS "uploaderEmail",
        u."avatar" AS "uploaderAvatar",
        ta."createdAt",
        ta."updatedAt",
        NULL::uuid AS "deliverableId",
        NULL::text AS "deliverableName",
        NULL::int AS "versionNumber"
      FROM "task_attachments" ta
      JOIN "tasks" t ON t."id" = ta."taskId"
      JOIN "projects" p ON p."id" = t."projectId"
      JOIN "organization_settings" o ON o."id" = ta."organizationId"
      LEFT JOIN "users" u ON u."id" = ta."uploadedBy"
      WHERE ${attWhereClause}
    )
    UNION ALL
    (
      SELECT
        tdv."id",
        'deliverable_version'::text AS "source",
        tdv."originalName",
        tdv."fileName",
        tdv."mimeType",
        tdv."fileSize",
        tdv."storageKey",
        tdv."driveFileId",
        tdv."url",
        td."taskId",
        t."title" AS "taskTitle",
        t."projectId",
        p."name" AS "projectName",
        o."companyName" AS "organizationName",
        tdv."uploadedBy",
        COALESCE(u."firstName" || ' ' || u."lastName", u."name", 'Unknown') AS "uploaderName",
        u."email" AS "uploaderEmail",
        u."avatar" AS "uploaderAvatar",
        tdv."createdAt",
        tdv."updatedAt",
        tdv."deliverableId",
        td."name" AS "deliverableName",
        tdv."versionNumber"
      FROM "task_deliverable_versions" tdv
      JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
      JOIN "tasks" t ON t."id" = td."taskId"
      JOIN "projects" p ON p."id" = t."projectId"
      JOIN "organization_settings" o ON o."id" = tdv."organizationId"
      LEFT JOIN "users" u ON u."id" = tdv."uploadedBy"
      WHERE ${verWhereClause}
    )
  ` as string;

  // Step 5: Count, data, summary, and project counts
  // IMPORTANT: UNION ALL must be wrapped in parentheses when used as subquery
  const countQuery = `SELECT COUNT(*)::int AS "total" FROM (${combinedQuery}) AS "combined"`;
  console.log('[FilesAssets] database query started', { queryType: 'count' });
  const countResult = await sequelize.query<{ total: number }>(countQuery, {
    replacements,
    type: QueryTypes.SELECT,
  });
  const total = countResult[0]?.total || 0;
  console.log('[FilesAssets] database query completed', { queryType: 'count', total });

  const dataQuery = `
    SELECT * FROM (${combinedQuery}) AS "combined"
    ORDER BY ${orderClause}
    LIMIT :limit OFFSET :offset
  `;
  console.log('[FilesAssets] database query started', { queryType: 'data' });
  const rows = await sequelize.query<{
    id: string;
    source: string;
    originalName: string;
    fileName: string | null;
    mimeType: string | null;
    fileSize: number | null;
    storageKey: string | null;
    driveFileId: string | null;
    url: string | null;
    taskId: string;
    taskTitle: string;
    projectId: string;
    projectName: string;
    organizationName: string;
    uploadedBy: number;
    uploaderName: string | null;
    uploaderEmail: string | null;
    uploaderAvatar: string | null;
    createdAt: Date;
    updatedAt: Date;
    deliverableId: string | null;
    deliverableName: string | null;
    versionNumber: number | null;
  }>(dataQuery, {
    replacements: { ...replacements, limit, offset },
    type: QueryTypes.SELECT,
  });
  console.log('[FilesAssets] database query completed', { queryType: 'data', rowCount: rows.length });

  const data = rows.map((row) => {
    let downloadUrl: string | null = null;
    if (row.source === 'attachment') {
      downloadUrl = row.url || (driveIdOf(row) ? `/api/tasks/${row.taskId}/attachments/${row.id}/download?preview` : null);
    } else {
      downloadUrl = row.url || (driveIdOf(row) || isPrivateKey(row.storageKey) ? `/api/tasks/${row.taskId}/deliverables/${row.deliverableId}/versions/${row.id}/download?preview` : null);
    }

    return {
      id: row.id,
      source: row.source,
      originalName: row.originalName,
      fileName: row.fileName,
      mimeType: row.mimeType,
      fileSize: row.fileSize,
      driveFileId: row.driveFileId,
      downloadUrl,
      category: classifyMime(row.mimeType),
      taskId: row.taskId,
      taskTitle: row.taskTitle,
      projectId: row.projectId,
      projectName: row.projectName,
      organizationName: row.organizationName,
      uploadedBy: row.uploadedBy,
      uploader: {
        id: row.uploadedBy,
        name: row.uploaderName,
        email: row.uploaderEmail,
        avatar: row.uploaderAvatar,
      },
      deliverableId: row.deliverableId || undefined,
      deliverableName: row.deliverableName || undefined,
      versionNumber: row.versionNumber || undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });

  // Summary counts (respect the same filters except type)
  const summaryAttWhere = attWhere.filter((w) => !w.includes('mimeType'));
  const summaryVerWhere = verWhere.filter((w) => !w.includes('mimeType'));

  const summaryAttClause = summaryAttWhere.join(' AND ');
  const summaryVerClause = summaryVerWhere.join(' AND ');

  const summaryCombined = `
    (
      SELECT ta."mimeType"
      FROM "task_attachments" ta
      JOIN "tasks" t ON t."id" = ta."taskId"
      JOIN "projects" p ON p."id" = t."projectId"
      WHERE ${summaryAttClause}
    )
    UNION ALL
    (
      SELECT tdv."mimeType"
      FROM "task_deliverable_versions" tdv
      JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
      JOIN "tasks" t ON t."id" = td."taskId"
      JOIN "projects" p ON p."id" = t."projectId"
      WHERE ${summaryVerClause}
    )
  ` as string;

  const summaryQuery = `
    SELECT
      COUNT(*)::int AS "total",
      COUNT(*) FILTER (WHERE "mimeType" LIKE 'image/%')::int AS "images",
      COUNT(*) FILTER (WHERE "mimeType" IN ('application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown'))::int AS "documents",
      COUNT(*) FILTER (WHERE "mimeType" IN ('application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'))::int AS "spreadsheets"
    FROM (${summaryCombined}) AS "s"
  `;
  console.log('[FilesAssets] database query started', { queryType: 'summary' });
  const summaryResult = await sequelize.query<{ total: number; images: number; documents: number; spreadsheets: number }>(summaryQuery, {
    replacements,
    type: QueryTypes.SELECT,
  });
  const summaryRow = summaryResult[0] || { total: 0, images: 0, documents: 0, spreadsheets: 0 };
  console.log('[FilesAssets] database query completed', { queryType: 'summary', summary: summaryRow });

  // Project-level file counts (respect same filters except type and projectId)
  const projectCountsQuery = `
    SELECT "projectId", "projectName", COUNT(*)::int AS "fileCount"
    FROM (${combinedQuery}) AS "combined"
    GROUP BY "projectId", "projectName"
    ORDER BY "fileCount" DESC
  `;
  console.log('[FilesAssets] database query started', { queryType: 'projectCounts' });
  const projectCounts = await sequelize.query<{ projectId: string; projectName: string; fileCount: number }>(projectCountsQuery, {
    replacements,
    type: QueryTypes.SELECT,
  });
  console.log('[FilesAssets] database query completed', { queryType: 'projectCounts', count: projectCounts.length });

  return {
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
    summary: {
      total: summaryRow.total,
      images: summaryRow.images,
      documents: summaryRow.documents,
      spreadsheets: summaryRow.spreadsheets,
      other: summaryRow.total - summaryRow.images - summaryRow.documents - summaryRow.spreadsheets,
    },
    projects: projectCounts.map((pc) => ({
      id: pc.projectId,
      name: pc.projectName,
      fileCount: pc.fileCount,
    })),
    organizationName,
  };
}

const FILE_COUNT_SUBQUERY = `
  (SELECT COUNT(*)::int FROM "task_attachments" ta WHERE ta."taskId" = "Task"."id") +
  (SELECT COUNT(*)::int FROM "task_deliverable_versions" tdv
   JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
   WHERE td."taskId" = "Task"."id" AND ${PUBLISHED_VERSION_SQL})
`;

const IMAGE_COUNT_SUBQUERY = `
  (SELECT COUNT(*)::int FROM "task_attachments" ta WHERE ta."taskId" = "Task"."id" AND ta."mimeType" LIKE 'image/%') +
  (SELECT COUNT(*)::int FROM "task_deliverable_versions" tdv
   JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
   WHERE td."taskId" = "Task"."id" AND ${PUBLISHED_VERSION_SQL} AND tdv."mimeType" LIKE 'image/%')
`;

export interface AssetProject {
  id: string;
  name: string;
  status: string | null;
  updatedAt: Date;
  fileCount: number;
  imageCount: number;
  documentCount: number;
  taskCount: number;
}

export async function listProjectsForAssets(
  organizationId: string,
  scope: ProjectScope = null,
): Promise<{ projects: AssetProject[]; organizationName: string }> {
  const orgResult = await sequelize.query<{ companyName: string }>(
    `SELECT "companyName" FROM "organization_settings" WHERE "id" = :orgId`,
    { replacements: { orgId: organizationId }, type: QueryTypes.SELECT },
  );
  const organizationName = orgResult[0]?.companyName || 'Unknown Organization';

  let visibleProjectIds: string[] | null = null;
  if (scope !== null) {
    const assigned = await Task.findAll({
      where: { organizationId, assigneeId: scope.userId },
      attributes: ['projectId'],
      group: ['projectId'],
      raw: true,
    });
    visibleProjectIds = [...new Set([...scope.projectIds, ...assigned.map((t) => t.projectId)])];
  }

  const projects = await Project.findAll({
    where: visibleProjectIds === null ? { organizationId } : { organizationId, id: visibleProjectIds },
    attributes: [
      'id',
      'name',
      'status',
      'updatedAt',
      [
        sequelize.literal(`(
          SELECT COUNT(*)::int FROM "task_attachments" ta
          JOIN "tasks" t ON t."id" = ta."taskId"
          WHERE t."projectId" = "Project"."id"
        ) + (
          SELECT COUNT(*)::int FROM "task_deliverable_versions" tdv
          JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
          JOIN "tasks" t ON t."id" = td."taskId"
          WHERE t."projectId" = "Project"."id" AND ${PUBLISHED_VERSION_SQL}
        ) + (
          SELECT COUNT(*)::int FROM "project_attachments" pa
          WHERE pa."projectId" = "Project"."id" AND pa."versionGroupId" IS NULL
        )`),
        'fileCount',
      ],
      [
        sequelize.literal(`(
          SELECT COUNT(*)::int FROM "task_attachments" ta
          JOIN "tasks" t ON t."id" = ta."taskId"
          WHERE t."projectId" = "Project"."id" AND ta."mimeType" LIKE 'image/%'
        ) + (
          SELECT COUNT(*)::int FROM "task_deliverable_versions" tdv
          JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
          JOIN "tasks" t ON t."id" = td."taskId"
          WHERE t."projectId" = "Project"."id" AND ${PUBLISHED_VERSION_SQL} AND tdv."mimeType" LIKE 'image/%'
        ) + (
          SELECT COUNT(*)::int FROM "project_attachments" pa
          WHERE pa."projectId" = "Project"."id" AND pa."versionGroupId" IS NULL AND pa."mimeType" LIKE 'image/%'
        )`),
        'imageCount',
      ],
      [
        sequelize.literal(`(
          SELECT COUNT(*)::int FROM "task_attachments" ta
          JOIN "tasks" t ON t."id" = ta."taskId"
          WHERE t."projectId" = "Project"."id"
          AND ta."mimeType" IN ('application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown')
        ) + (
          SELECT COUNT(*)::int FROM "task_deliverable_versions" tdv
          JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
          JOIN "tasks" t ON t."id" = td."taskId"
          WHERE t."projectId" = "Project"."id" AND ${PUBLISHED_VERSION_SQL}
          AND tdv."mimeType" IN ('application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown')
        ) + (
          SELECT COUNT(*)::int FROM "project_attachments" pa
          WHERE pa."projectId" = "Project"."id" AND pa."versionGroupId" IS NULL
          AND pa."mimeType" IN ('application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown')
        )`),
        'documentCount',
      ],
      [
        sequelize.literal(`(
          SELECT COUNT(*)::int FROM "tasks" WHERE "tasks"."projectId" = "Project"."id"
        )`),
        'taskCount',
      ],
    ],
    order: [['updatedAt', 'DESC']],
    raw: true,
    nest: true,
  });

  return {
    projects: projects.map((p) => ({
      id: (p as any).id,
      name: (p as any).name,
      status: (p as any).status,
      updatedAt: (p as any).updatedAt,
      fileCount: Number((p as any).fileCount) || 0,
      imageCount: Number((p as any).imageCount) || 0,
      documentCount: Number((p as any).documentCount) || 0,
      taskCount: Number((p as any).taskCount) || 0,
    })),
    organizationName,
  };
}

export interface AssetTask {
  id: string;
  title: string;
  taskType: string;
  parentTaskId: string | null;
  status: string | null;
  statusColor: string | null;
  deadline: string | null;
  updatedAt: Date;
  fileCount: number;
  imageCount: number;
  documentCount: number;
  subtaskCount: number;
}

export async function listTasksForProject(
  organizationId: string,
  projectId: string,
  scope: ProjectScope = null,
): Promise<{ tasks: AssetTask[]; projectName: string }> {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['id', 'name'],
    raw: true,
  });

  if (!project) {
    throw new Error('Project not found');
  }

  // Outside their own projects a person only sees the tasks assigned to them.
  const ownTasksOnly = !seesWholeProject(scope, projectId);
  if (ownTasksOnly) {
    const assignedHere = await Task.count({
      where: { organizationId, projectId, assigneeId: scope!.userId },
    });
    if (assignedHere === 0) {
      throw new Error('Project not found');
    }
  }

  const tasks = await Task.findAll({
    where: ownTasksOnly
      ? { organizationId, projectId, assigneeId: scope!.userId }
      : { organizationId, projectId },
    attributes: [
      'id',
      'title',
      'taskType',
      'parentTaskId',
      'statusId',
      'deadline',
      'updatedAt',
      [sequelize.literal(`(${FILE_COUNT_SUBQUERY})`), 'fileCount'],
      [sequelize.literal(`(${IMAGE_COUNT_SUBQUERY})`), 'imageCount'],
      [
        sequelize.literal(`(
          (SELECT COUNT(*)::int FROM "task_attachments" ta WHERE ta."taskId" = "Task"."id"
           AND ta."mimeType" IN ('application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown'))
          + (SELECT COUNT(*)::int FROM "task_deliverable_versions" tdv
             JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
             WHERE td."taskId" = "Task"."id" AND ${PUBLISHED_VERSION_SQL}
             AND tdv."mimeType" IN ('application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown'))
        )`),
        'documentCount',
      ],
      [
        sequelize.literal(`(
          SELECT COUNT(*)::int FROM "tasks" sub WHERE sub."parentTaskId" = "Task"."id"
        )`),
        'subtaskCount',
      ],
    ],
    include: [
      {
        model: TaskStatus,
        as: 'taskStatus',
        attributes: ['id', 'name', 'color'],
        required: false,
      },
    ],
    order: [
      ['taskType', 'ASC'],
      ['createdAt', 'ASC'],
    ],
    raw: true,
    nest: true,
  });

  return {
    tasks: tasks.map((t) => ({
      id: (t as any).id,
      title: (t as any).title,
      taskType: (t as any).taskType,
      parentTaskId: (t as any).parentTaskId,
      status: (t as any).taskStatus?.name ?? null,
      statusColor: (t as any).taskStatus?.color ?? null,
      deadline: (t as any).deadline,
      updatedAt: (t as any).updatedAt,
      fileCount: Number((t as any).fileCount) || 0,
      imageCount: Number((t as any).imageCount) || 0,
      documentCount: Number((t as any).documentCount) || 0,
      subtaskCount: Number((t as any).subtaskCount) || 0,
    })),
    projectName: project.name,
  };
}

export interface AssetFile {
  id: string;
  source: 'attachment' | 'deliverable_version';
  originalName: string;
  fileName: string | null;
  mimeType: string | null;
  fileSize: number | null;
  driveFileId: string | null;
  downloadUrl: string | null;
  category: FileCategory;
  uploadedBy: number;
  uploader: { id: number; name: string | null; email: string | null; avatar: string | null };
  deliverableId?: string;
  deliverableName?: string;
  versionNumber?: number;
  createdAt: Date;
  updatedAt: Date;
}

export async function listFilesForTask(
  organizationId: string,
  taskId: string,
  scope: ProjectScope = null,
): Promise<{ files: AssetFile[]; taskTitle: string; projectName: string }> {
  const task = await Task.findOne({
    where: { id: taskId, organizationId },
    attributes: ['id', 'title', 'projectId', 'assigneeId'],
    include: [{ model: Project, as: 'project', attributes: ['id', 'name'] }],
    raw: true,
    nest: true,
  });

  // The task's project comes back empty when that project was deleted.
  const visible =
    !!task &&
    !!(task as any).project?.id &&
    (seesWholeProject(scope, (task as any).projectId) || (task as any).assigneeId === scope?.userId);
  if (!task || !visible) {
    throw new Error('Task not found');
  }

  const taskTitle = (task as any).title;
  const projectName = (task as any).project?.name || 'Unknown Project';

  const attachments = await TaskAttachment.findAll({
    where: { organizationId, taskId },
    include: [{ model: User, as: 'uploader', attributes: ['id', 'name', 'email', 'avatar'] }],
    order: [['createdAt', 'DESC']],
    raw: true,
    nest: true,
  });

  const deliverableVersions = await TaskDeliverableVersion.findAll({
    where: {
      organizationId,
      [Op.or]: [{ approvalStatus: null }, { approvalStatus: { [Op.ne]: 'DRAFT' } }],
    },
    include: [
      {
        model: TaskDeliverable,
        as: 'deliverable',
        where: { taskId },
        attributes: ['id', 'name'],
      },
      { model: User, as: 'uploader', attributes: ['id', 'name', 'email', 'avatar'] },
    ],
    order: [['createdAt', 'DESC']],
    raw: true,
    nest: true,
  });

  const files: AssetFile[] = [];

  for (const att of attachments) {
    const a = att as any;
    let downloadUrl: string | null = null;
    if (a.url) {
      downloadUrl = a.url;
    } else if (a.driveFileId) {
      downloadUrl = `/api/tasks/${taskId}/attachments/${a.id}/download`;
    }

    files.push({
      id: a.id,
      source: 'attachment',
      originalName: a.originalName,
      fileName: a.fileName,
      mimeType: a.mimeType,
      fileSize: a.fileSize,
      driveFileId: a.driveFileId,
      downloadUrl,
      category: classifyMime(a.mimeType),
      uploadedBy: a.uploadedBy,
      uploader: a.uploader || { id: a.uploadedBy, name: null, email: null, avatar: null },
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    });
  }

  for (const ver of deliverableVersions) {
    const v = ver as any;
    let downloadUrl: string | null = null;
    if (v.url) {
      downloadUrl = v.url;
    } else if (v.driveFileId || isPrivateKey(v.storageKey)) {
      downloadUrl = `/api/tasks/${taskId}/deliverables/${v.deliverableId}/versions/${v.id}/download`;
    }

    files.push({
      id: v.id,
      source: 'deliverable_version',
      originalName: v.originalName,
      fileName: v.fileName,
      mimeType: v.mimeType,
      fileSize: v.fileSize,
      driveFileId: v.driveFileId,
      downloadUrl,
      category: classifyMime(v.mimeType),
      uploadedBy: v.uploadedBy,
      uploader: v.uploader || { id: v.uploadedBy, name: null, email: null, avatar: null },
      deliverableId: v.deliverable?.id || v.deliverableId,
      deliverableName: v.deliverable?.name,
      versionNumber: v.versionNumber,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    });
  }

  files.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return { files, taskTitle, projectName };
}

export interface FileSearchResult {
  id: string;
  source: 'attachment' | 'deliverable_version' | 'project_file';
  originalName: string;
  mimeType: string | null;
  fileSize: number | null;
  category: FileCategory;
  downloadUrl: string | null;
  projectId: string;
  projectName: string;
  taskId: string | null;
  taskTitle: string | null;
  folderName: string | null;
  versionNumber: number | null;
  uploaderName: string | null;
  createdAt: Date;
}

const SEARCH_LIMIT = 50;

/** Escapes LIKE wildcards so a search for "50%" means the text "50%". */
function likePattern(text: string): string {
  return `%${text.replace(/[\%_]/g, '\$&')}%`;
}

/**
 * Files whose name contains the text, across task attachments, design versions and the
 * project's own files (newest version only). Task files follow the task-list rule
 * (`scope`); project files follow who may open the project (`projectIds`, null = all).
 */
export async function searchFiles(
  organizationId: string,
  text: string,
  scope: ProjectScope,
  projectIds: string[] | null,
): Promise<FileSearchResult[]> {
  const replacements: Record<string, unknown> = { orgId: organizationId, pattern: likePattern(text), limit: SEARCH_LIMIT };

  let taskVisible = 'TRUE';
  if (scope !== null) {
    replacements.scopeUserId = scope.userId;
    taskVisible = `t."assigneeId" = :scopeUserId`;
    if (scope.projectIds.length > 0) {
      taskVisible = `(t."projectId" IN (:scopeProjectIds) OR ${taskVisible})`;
      replacements.scopeProjectIds = scope.projectIds;
    }
  }

  let projectVisible = 'TRUE';
  if (projectIds !== null) {
    if (projectIds.length === 0) projectVisible = 'FALSE';
    else {
      projectVisible = `pa."projectId" IN (:fileProjectIds)`;
      replacements.fileProjectIds = projectIds;
    }
  }

  const rows = await sequelize.query<{
    id: string;
    source: FileSearchResult['source'];
    originalName: string;
    mimeType: string | null;
    fileSize: number | null;
    url: string | null;
    driveFileId: string | null;
    storageKey: string | null;
    projectId: string;
    projectName: string;
    taskId: string | null;
    taskTitle: string | null;
    deliverableId: string | null;
    folderName: string | null;
    versionNumber: number | null;
    uploaderName: string | null;
    createdAt: Date;
  }>(
    `SELECT * FROM (
      (
        SELECT ta."id", 'attachment'::text AS "source", ta."originalName", ta."mimeType", ta."fileSize",
               ta."url", ta."driveFileId", ta."storageKey",
               t."projectId", p."name" AS "projectName", ta."taskId", t."title" AS "taskTitle",
               NULL::uuid AS "deliverableId", NULL::text AS "folderName", NULL::int AS "versionNumber",
               u."name" AS "uploaderName", ta."createdAt"
        FROM "task_attachments" ta
        JOIN "tasks" t ON t."id" = ta."taskId"
        JOIN "projects" p ON p."id" = t."projectId"
        LEFT JOIN "users" u ON u."id" = ta."uploadedBy"
        WHERE ta."organizationId" = :orgId AND p."deletedAt" IS NULL
          AND ta."originalName" ILIKE :pattern AND ${taskVisible}
      )
      UNION ALL
      (
        SELECT tdv."id", 'deliverable_version'::text, tdv."originalName", tdv."mimeType", tdv."fileSize",
               tdv."url", tdv."driveFileId", tdv."storageKey",
               t."projectId", p."name", td."taskId", t."title",
               tdv."deliverableId", NULL::text, tdv."versionNumber",
               u."name", tdv."createdAt"
        FROM "task_deliverable_versions" tdv
        JOIN "task_deliverables" td ON td."id" = tdv."deliverableId"
        JOIN "tasks" t ON t."id" = td."taskId"
        JOIN "projects" p ON p."id" = t."projectId"
        LEFT JOIN "users" u ON u."id" = tdv."uploadedBy"
        WHERE tdv."organizationId" = :orgId AND p."deletedAt" IS NULL AND ${PUBLISHED_VERSION_SQL}
          AND tdv."originalName" ILIKE :pattern AND ${taskVisible}
      )
      UNION ALL
      (
        SELECT pa."id", 'project_file'::text, pa."originalName", pa."mimeType", pa."fileSize",
               NULL::text, pa."driveFileId", pa."storageKey",
               pa."projectId", p."name", NULL::uuid, NULL::text,
               NULL::uuid, f."name", pa."versionNumber",
               u."name", pa."createdAt"
        FROM "project_attachments" pa
        JOIN "projects" p ON p."id" = pa."projectId"
        LEFT JOIN "project_file_folders" f ON f."id" = pa."folderId"
        LEFT JOIN "users" u ON u."id" = pa."uploadedBy"
        WHERE pa."organizationId" = :orgId AND p."deletedAt" IS NULL
          AND pa."originalName" ILIKE :pattern AND ${projectVisible}
          AND NOT EXISTS (
            SELECT 1 FROM "project_attachments" newer
            WHERE COALESCE(newer."versionGroupId", newer."id") = COALESCE(pa."versionGroupId", pa."id")
              AND newer."versionNumber" > pa."versionNumber"
          )
      )
    ) AS "found"
    ORDER BY "createdAt" DESC
    LIMIT :limit`,
    { replacements, type: QueryTypes.SELECT },
  );

  return rows.map((row) => {
    let downloadUrl: string | null = row.url;
    if (row.source === 'project_file') {
      downloadUrl = `/api/files-assets/projects/${row.projectId}/files/${row.id}/download`;
    } else if (!downloadUrl && (row.driveFileId || row.storageKey)) {
      downloadUrl =
        row.source === 'attachment'
          ? `/api/tasks/${row.taskId}/attachments/${row.id}/download`
          : `/api/tasks/${row.taskId}/deliverables/${row.deliverableId}/versions/${row.id}/download`;
    }
    return {
      id: row.id,
      source: row.source,
      originalName: row.originalName,
      mimeType: row.mimeType,
      fileSize: row.fileSize,
      category: classifyMime(row.mimeType),
      downloadUrl,
      projectId: row.projectId,
      projectName: row.projectName,
      taskId: row.taskId,
      taskTitle: row.taskTitle,
      folderName: row.folderName,
      versionNumber: row.versionNumber,
      uploaderName: row.uploaderName,
      createdAt: row.createdAt,
    };
  });
}
