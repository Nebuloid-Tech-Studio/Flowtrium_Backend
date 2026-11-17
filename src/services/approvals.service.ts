import { Op } from 'sequelize';
import { Project } from '../models/project.model';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { User } from '../models/user.model';
import { OrganizationSetting } from '../models/organization.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { DeliverableApprovalState, Role, TaskPriority, AttachmentType } from '../types';
import { TaskAuthorizationService } from './task-authorization.service';
import { toVersionJson } from './task-deliverable.service';

const taskAuthorization = new TaskAuthorizationService();

const USER_ATTRS = ['id', 'name', 'email', 'avatar'];

const USER_INCLUDES = [
  { model: User, as: 'uploader', attributes: USER_ATTRS },
  { model: User, as: 'submitter', attributes: USER_ATTRS },
  { model: User, as: 'decider', attributes: USER_ATTRS },
];

export interface ApprovalsQuery {
  page?: number;
  limit?: number;
  search?: string;
  status?: 'ALL' | DeliverableApprovalState;
  projectId?: string;
  priority?: TaskPriority;
  deliveryType?: AttachmentType;
}

export interface ApprovalSummary {
  pendingReview: number;
  dueToday: number;
  overdue: number;
  approved: number;
  rejected: number;
  total: number;
}

export interface ApprovalsPageResult {
  items: Array<Record<string, unknown>>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  summary: ApprovalSummary;
  statusCounts: Record<string, number>;
}

const VALID_APPROVAL_STATES = new Set<string>(Object.values(DeliverableApprovalState));

function buildTaskWhere(
  organizationId: string,
  approvalScope: string[] | null,
  query: ApprovalsQuery,
): Record<string, unknown> {
  const where: Record<string, unknown> = { organizationId };

  const projectIdClauses: Array<unknown> = [];
  if (approvalScope !== null) {
    projectIdClauses.push({ [Op.in]: approvalScope });
  }
  if (query.projectId) {
    projectIdClauses.push(query.projectId);
  }
  if (projectIdClauses.length === 1) {
    where.projectId = projectIdClauses[0];
  } else if (projectIdClauses.length > 1) {
    where.projectId = { [Op.and]: projectIdClauses };
  }

  if (query.priority) {
    where.priority = query.priority;
  }

  return where;
}

async function loadLatestVersions(
  organizationId: string,
  deliverableIds: string[],
): Promise<Map<string, TaskDeliverableVersion>> {
  const latestByDeliverable = new Map<string, TaskDeliverableVersion>();
  if (deliverableIds.length === 0) {
    return latestByDeliverable;
  }

  const versions = await TaskDeliverableVersion.findAll({
    where: { organizationId, deliverableId: { [Op.in]: deliverableIds } },
    include: USER_INCLUDES,
    order: [['versionNumber', 'DESC']],
  });

  for (const version of versions) {
    if (!latestByDeliverable.has(version.deliverableId)) {
      latestByDeliverable.set(version.deliverableId, version);
    }
  }
  return latestByDeliverable;
}

function toApprovalItem(
  deliverable: TaskDeliverable,
  latest: TaskDeliverableVersion | null,
): Record<string, unknown> {
  const d = deliverable.toJSON() as any;
  const t = d.task || null;
  const l = latest ? latest.toJSON() : null;

  return {
    id: d.id,
    taskId: d.taskId,
    deliverableId: d.id,
    name: d.name,
    description: d.description,
    requiresApproval: d.requiresApproval,
    deliveryType: l ? l.deliveryType : null,
    approvalStatus: d.approvalStatus,
    latestVersionNumber: d.latestVersionNumber,
    // The task id lets a Drive-stored file get its signed-in download address.
    latestVersion: latest ? toVersionJson(latest, d.taskId) : null,
    task: {
      id: t ? t.id : null,
      title: t ? t.title : null,
      description: t ? t.description : null,
      priority: t ? t.priority : null,
      deadline: t ? t.deadline || null : null,
      projectId: t ? t.projectId : null,
      project: t && t.project ? { id: t.project.id, name: t.project.name } : null,
      assignee: t ? t.assignee || null : null,
      status: t ? t.taskStatus || null : null,
      taskType: t ? t.taskType : null,
    },
    // Convenience reviewer IDs (the actual persons are exposed via latestVersion).
    submittedBy: l ? l.submittedBy : null,
    submittedAt: l ? l.submittedAt : null,
    decidedBy: l ? l.decidedBy : null,
    decidedAt: l ? l.decidedAt : null,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

/**
 * Aggregate counts for the Approvals summary cards and filter tabs. Computed
 * over the full authorized scope (ignoring search/status/project/priority
 * query filters) so the cards and tab badges stay stable while browsing.
 */
async function computeInboxStats(
  organizationId: string,
  approvalScope: string[] | null,
  deliveryType?: AttachmentType,
  ownWorkOf?: number,
): Promise<{ summary: ApprovalSummary; statusCounts: Record<string, number> }> {
  const scopeTaskWhere: Record<string, unknown> = { organizationId };
  // Counts cover the same items as the list: someone who approves nothing sees their own work.
  if (ownWorkOf !== undefined) {
    scopeTaskWhere.assigneeId = ownWorkOf;
  } else if (approvalScope !== null) {
    scopeTaskWhere.projectId = { [Op.in]: approvalScope };
  }

  const deliverables = await TaskDeliverable.findAll({
    where: {
      organizationId,
      requiresApproval: true,
      latestVersionNumber: { [Op.ne]: null },
    },
    attributes: ['id', 'approvalStatus'],
    include: [
      {
        model: Task,
        as: 'task',
        required: true,
        where: scopeTaskWhere,
        attributes: ['id', 'deadline'],
      },
    ],
  });

  // When filtering by deliveryType, load latest versions to filter stats.
  let latestVersionMap: Map<string, TaskDeliverableVersion> | null = null;
  if (deliveryType) {
    const deliverableIds = deliverables.map((d) => (d.toJSON() as any).id);
    latestVersionMap = await loadLatestVersions(organizationId, deliverableIds);
  }

  let pendingReview = 0;
  let approved = 0;
  let rejected = 0;
  let dueToday = 0;
  let overdue = 0;
  const statusCounts: Record<string, number> = { ALL: 0 };

  // "Today" as the organization sees it; deadlines are plain YYYY-MM-DD dates.
  const organization = await OrganizationSetting.findByPk(organizationId, { attributes: ['timezone'] });
  let today: string;
  try {
    today = new Intl.DateTimeFormat('en-CA', { timeZone: organization?.timezone || 'Asia/Kolkata' }).format(new Date());
  } catch {
    today = new Date().toISOString().slice(0, 10);
  }
  for (const deliverable of deliverables) {
    const d = deliverable.toJSON() as any;

    // Filter by deliveryType on the latest version if requested.
    if (deliveryType && latestVersionMap) {
      const latest = latestVersionMap.get(d.id);
      if (!latest || latest.deliveryType !== deliveryType) {
        continue;
      }
    }

    const status: string | null = d.approvalStatus || null;

    statusCounts.ALL += 1;
    if (status === DeliverableApprovalState.PENDING_APPROVAL) {
      pendingReview += 1;
    } else if (status === DeliverableApprovalState.APPROVED) {
      approved += 1;
    } else if (
      status === DeliverableApprovalState.REJECTED ||
      status === DeliverableApprovalState.CHANGES_REQUESTED
    ) {
      rejected += 1;
    }

    // Only work still waiting for a decision can be due or overdue; approved work is done.
    const deadline = d.task?.deadline ? String(d.task.deadline).slice(0, 10) : null;
    const waiting =
      status !== DeliverableApprovalState.APPROVED &&
      status !== DeliverableApprovalState.REJECTED;
    if (deadline && waiting) {
      if (deadline < today) {
        overdue += 1;
      } else if (deadline === today) {
        dueToday += 1;
      }
    }

    const key = status || 'DRAFT';
    statusCounts[key] = (statusCounts[key] || 0) + 1;
  }

  for (const state of Object.values(DeliverableApprovalState)) {
    if (statusCounts[state] === undefined) {
      statusCounts[state] = 0;
    }
  }

  return {
    summary: {
      pendingReview,
      dueToday,
      overdue,
      approved,
      rejected,
      total: statusCounts.ALL,
    },
    statusCounts,
  };
}

export async function listApprovals(
  userRole: Role,
  userId: number,
  organizationId: string,
  query: ApprovalsQuery = {},
): Promise<ApprovalsPageResult> {
  const approvalScope = await taskAuthorization.resolveApprovalScope(
    userRole,
    userId,
    organizationId,
  );
  // People who approve nothing (employees) see their own submitted work and its decisions instead.
  const ownWorkOnly = approvalScope !== null && approvalScope.length === 0;

  const deliverableWhere: Record<string | symbol, unknown> = {
    organizationId,
    requiresApproval: true,
    latestVersionNumber: { [Op.ne]: null },
  };

  if (query.search) {
    deliverableWhere[Op.or] = [
      { name: { [Op.iLike]: `%${query.search}%` } },
      { '$task.title$': { [Op.iLike]: `%${query.search}%` } },
      { '$task.project.name$': { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  if (query.status && query.status !== 'ALL' && VALID_APPROVAL_STATES.has(query.status)) {
    deliverableWhere.approvalStatus = query.status;
  }

  const page = Math.max(1, query.page || 1);
  const limit = Math.min(100, Math.max(1, query.limit || 10));
  const offset = (page - 1) * limit;

  // When filtering by deliveryType (which lives on versions, not deliverables),
  // over-fetch to compensate for items that will be filtered out.
  const needsDeliveryTypeFilter = !!query.deliveryType;
  const fetchLimit = needsDeliveryTypeFilter ? Math.min(100, limit * 4) : limit;
  const fetchOffset = needsDeliveryTypeFilter ? 0 : offset;

  const include = [
    {
      model: Task,
      as: 'task',
      required: true,
      where: ownWorkOnly
        ? { ...buildTaskWhere(organizationId, null, query), assigneeId: userId }
        : buildTaskWhere(organizationId, approvalScope, query),
      attributes: [
        'id',
        'title',
        'priority',
        'deadline',
        'taskType',
        'projectId',
        'statusId',
        'assigneeId',
      ],
      include: [
        { model: Project, as: 'project', attributes: ['id', 'name'] },
        { model: User, as: 'assignee', attributes: USER_ATTRS },
        {
          model: TaskStatus,
          as: 'taskStatus',
          attributes: ['id', 'name', 'color', 'isCompleted'],
        },
      ],
    },
  ];

  const { rows, count } = await TaskDeliverable.findAndCountAll({
    where: deliverableWhere,
    include,
    distinct: true,
    order: [
      ['updatedAt', 'DESC'],
      ['createdAt', 'DESC'],
    ],
    limit: fetchLimit,
    offset: fetchOffset,
  });

  const latestByDeliverable = await loadLatestVersions(
    organizationId,
    rows.map((d) => d.id),
  );

  const items: Array<Record<string, unknown>> = [];
  for (const deliverable of rows) {
    const latest = latestByDeliverable.get(deliverable.id) || null;
    if (!latest) {
      continue;
    }
    // Filter by deliveryType on the latest version if requested.
    if (needsDeliveryTypeFilter && latest.deliveryType !== query.deliveryType) {
      continue;
    }
    items.push(toApprovalItem(deliverable, latest));
  }

  // When filtering by deliveryType, paginate the filtered results in-memory.
  let paginatedItems = items;
  let filteredCount = Number(count);
  if (needsDeliveryTypeFilter) {
    filteredCount = items.length;
    const start = (page - 1) * limit;
    paginatedItems = items.slice(start, start + limit);
  }

  const { summary, statusCounts } = await computeInboxStats(
    organizationId,
    approvalScope,
    query.deliveryType,
    ownWorkOnly ? userId : undefined,
  );

  return {
    items: needsDeliveryTypeFilter ? paginatedItems : items,
    pagination: {
      page,
      limit,
      total: needsDeliveryTypeFilter ? filteredCount : Number(count),
      totalPages: Math.ceil((needsDeliveryTypeFilter ? filteredCount : Number(count)) / limit),
    },
    summary,
    statusCounts,
  };
}