/**
 * The design Approvals list. The database applies who may see what, picks each design's latest submitted version, and
 * filters, counts and pages the result, so the records, the totals, the cards and the project choices all come from one
 * definition. What a person can decide comes from `approval-eligibility`.
 */
import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/database';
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
import { markExpiredFiles } from './design-expiry';
import { decidableDesignIds } from './approval-eligibility';
import { findTaskStatusByName } from './task-activity.service';
import { completedStatusIds, projectStateFrom } from './project-state';
import { openTaskSql, redactIntegrationSources, subtaskScope } from './task-visibility';
import {
  ApprovalCard,
  ApprovalSort,
  ApprovalView,
  containsPattern,
  dateIn,
  dayWindow,
  orderClause,
  recentSince,
  shiftDay,
  startOfDayIn,
  usableTimezone,
} from './approval-list-rules';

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
  view?: ApprovalView;
  /** One summary card: exactly the records its number counts. */
  card?: ApprovalCard;
  /** Submission dates as the organization sees them, YYYY-MM-DD, both ends included. */
  submittedFrom?: string;
  submittedTo?: string;
  sort?: ApprovalSort;
}

export interface ApprovalSummary {
  awaitingMyReview: number;
  dueToday: number;
  overdue: number;
  recentlyApproved: number;
}

export interface ApprovalsPageResult {
  items: Array<Record<string, unknown>>;
  pagination: { page: number; limit: number; total: number; totalPages: number };
  summary: ApprovalSummary;
  statusCounts: Record<string, number>;
  /** The projects that have a record this person can see here, for the project filter. */
  projects: Array<{ id: string; name: string }>;
}

type Replacements = Record<string, unknown>;

function select<T extends object>(sql: string, replacements: Replacements): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT }) as Promise<T[]>;
}

/** "column IN (...)", or FALSE for an empty list, which SQL cannot write as IN (). */
function isOneOf(column: string, name: string, values: unknown[], replacements: Replacements): string {
  if (values.length === 0) return 'FALSE';
  replacements[name] = values;
  return `${column} IN (:${name})`;
}

/** A submitted version: one with no status needed no approval; a draft was never submitted. */
const submitted = (alias: string) => `(${alias}."approvalStatus" IS NULL OR ${alias}."approvalStatus" <> 'DRAFT')`;

const SUBMITTED_ON = 'COALESCE(v."submittedAt", v."createdAt")';

/**
 * The records this person may see here, as the FROM and WHERE every query below shares. A record is listed when the
 * person may open its task, and it is theirs to approve, their own submission or assigned work, or one they decided.
 */
async function listScope(
  userRole: Role,
  userId: number,
  organizationId: string,
  actionableIds: string[],
  deliveryType: AttachmentType | undefined,
) {
  const [authority, visibility] = await Promise.all([
    taskAuthorization.approvalAuthority(userRole, userId, organizationId),
    subtaskScope(userRole, userId, organizationId),
  ]);
  const replacements: Replacements = { organizationId, viewer: userId };
  const actionable = isOneOf('d."id"', 'actionable', actionableIds, replacements);
  const mine = `(t."assigneeId" = :viewer OR EXISTS (
      SELECT 1 FROM "task_deliverable_versions" own
       WHERE own."deliverableId" = d."id" AND own."organizationId" = :organizationId
         AND own."submittedBy" = :viewer AND ${submitted('own')}))`;
  const decidedByMe = 'v."decidedBy" = :viewer';

  const conditions = [
    'd."organizationId" = :organizationId',
    'd."requiresApproval" = true',
    'd."latestVersionNumber" IS NOT NULL',
    // A design removed or withdrawn by its assignee is outside the active submission: it is not counted here.
    'd."withdrawnAt" IS NULL',
  ];
  if (deliveryType) {
    conditions.push('v."deliveryType" = :deliveryType');
    replacements.deliveryType = deliveryType;
  }
  if (visibility) {
    // Having once submitted or decided something opens nothing: the task must still be open to them.
    const open = openTaskSql('t', visibility);
    Object.assign(replacements, open.replacements);
    conditions.push(open.sql);
  }
  if (authority) {
    const approves = ['t."assignedBy" = :viewer'];
    if (authority.projectIds.length > 0) {
      const inProject = isOneOf('t."projectId"', 'approves', authority.projectIds, replacements);
      let assigner = 't."assignedBy" IS NULL';
      if (authority.ownerIds.length > 0) {
        replacements.owners = authority.ownerIds;
        assigner += ' OR t."assignedBy" NOT IN (:owners)';
      } else {
        assigner += ' OR t."assignedBy" IS NOT NULL';
      }
      approves.push(`(${inProject} AND (${assigner}))`);
    }
    conditions.push(`(${[...approves, mine, decidedByMe, actionable].join(' OR ')})`);
  }

  const from = `FROM "task_deliverables" d
    JOIN "tasks" t ON t."id" = d."taskId" AND t."organizationId" = :organizationId
    JOIN "projects" p ON p."id" = t."projectId" AND p."organizationId" = :organizationId AND p."deletedAt" IS NULL
    JOIN LATERAL (
      SELECT latest.* FROM "task_deliverable_versions" latest
       WHERE latest."deliverableId" = d."id" AND latest."organizationId" = :organizationId AND ${submitted('latest')}
       ORDER BY latest."versionNumber" DESC LIMIT 1
    ) v ON TRUE`;

  return { from, conditions, replacements, actionable, mine, decidedByMe, effectiveStatus: effectiveStatusSql() };
}

/**
 * The status each approved record presents here, in SQL: an open revision round on this exact design and version
 * (mirrors `isRevisionOpen`) overrides it red for a rejection and amber for anything else; short of that, a higher
 * level's own live decision on the same version (it was integrated into a parent task) does the same, and leaves it
 * Pending Review while that level has not decided yet. Anything other than an approved record stands as itself.
 * Mirrors the pure rule in `design-status.ts`, in SQL so it can group, count and filter here too.
 */
function effectiveStatusSql(): string {
  const openRound = (extra: string) => `EXISTS (
      SELECT 1 FROM "task_activity_logs" rr
       WHERE rr."organizationId" = :organizationId AND rr."taskId" = t."id" AND rr."action" = 'UPDATED'
         AND rr."details"->>'type' IN ('REVISION_REQUESTED', 'SUBTASK_RETURNED')
         AND rr."details"->>'deliverableId' = d."id"::text
         AND COALESCE((rr."details"->>'versionNumber')::int, 0) >= COALESCE(d."latestVersionNumber", 0)
         ${extra}
    )`;
  const higherCopy = (status: string) => `EXISTS (
      SELECT 1 FROM "task_integrations" ti
       JOIN "task_deliverable_versions" copy ON copy."id" = ti."id"
       WHERE ti."organizationId" = :organizationId AND ti."sourceVersionId" = v."id" AND copy."approvalStatus" ${status}
    )`;
  return `(
    CASE
      WHEN v."approvalStatus" IS DISTINCT FROM 'APPROVED' THEN v."approvalStatus"::text
      WHEN ${openRound(`AND rr."details"->>'decision' = 'REJECTED'`)} THEN 'REJECTED'
      WHEN ${openRound('')} THEN 'CHANGES_REQUESTED'
      WHEN ${higherCopy("= 'REJECTED'")} THEN 'REJECTED'
      WHEN ${higherCopy("= 'CHANGES_REQUESTED'")} THEN 'CHANGES_REQUESTED'
      WHEN ${higherCopy("IS DISTINCT FROM 'APPROVED'")} THEN 'PENDING_APPROVAL'
      ELSE 'APPROVED'
    END
  )`;
}

type Scope = Awaited<ReturnType<typeof listScope>>;

/** Each card's condition. The card's number and its filtered list use this one text. */
function cardConditions(scope: Scope): Record<ApprovalCard, string> {
  return {
    AWAITING_MY_REVIEW: scope.actionable,
    DUE_TODAY: `(${scope.actionable} AND t."deadline" = :today)`,
    OVERDUE: `(${scope.actionable} AND t."deadline" < :today)`,
    // A timestamp, compared with UTC instants computed from the organization's calendar days. A design later reopened
    // by a rejection or a higher level's own decision no longer counts as recently approved.
    RECENTLY_APPROVED: `(${scope.effectiveStatus} = 'APPROVED' AND v."decidedAt" >= :recentStart AND v."decidedAt" < :recentEnd)`,
  };
}

const whereOf = (conditions: string[]) => `WHERE ${conditions.join(' AND ')}`;

/** The filters other than status and card, which the status tabs' numbers also respect. */
function filterConditions(
  scope: Scope,
  query: ApprovalsQuery,
  replacements: Replacements,
  timezone: string,
): string[] {
  const conditions: string[] = [];
  if (query.view === 'MY_SUBMISSIONS') conditions.push(scope.mine);
  if (query.view === 'MY_REVIEWS') conditions.push(`(${scope.actionable} OR ${scope.decidedByMe})`);
  if (query.projectId) {
    conditions.push('t."projectId" = :projectId');
    replacements.projectId = query.projectId;
  }
  if (query.priority) {
    conditions.push('t."priority" = :priority');
    replacements.priority = query.priority;
  }
  if (query.search) {
    conditions.push('(d."name" ILIKE :search OR t."title" ILIKE :search OR p."name" ILIKE :search)');
    replacements.search = containsPattern(query.search);
  }
  // Calendar days of the organization, as half-open instants: from the first moment of the first day, up to the first
  // moment of the day after the last.
  if (query.submittedFrom) {
    conditions.push(`${SUBMITTED_ON} >= :submittedStart`);
    replacements.submittedStart = startOfDayIn(timezone, query.submittedFrom).toISOString();
  }
  if (query.submittedTo) {
    conditions.push(`${SUBMITTED_ON} < :submittedEnd`);
    replacements.submittedEnd = startOfDayIn(timezone, shiftDay(query.submittedTo, 1)).toISOString();
  }
  return conditions;
}

interface PageRow {
  id: string;
  versionId: string;
  effectiveStatus: string | null;
}

/** Loads the page's designs, in the order the database put them in. */
async function loadItems(
  userRole: Role,
  userId: number,
  organizationId: string,
  rows: PageRow[],
  actionable: Set<string>,
): Promise<Array<Record<string, unknown>>> {
  if (rows.length === 0) return [];
  const [designs, versions, underReview, completedIds] = await Promise.all([
    TaskDeliverable.findAll({
      where: { organizationId, id: { [Op.in]: rows.map((r) => r.id) } },
      include: [
        {
          model: Task,
          as: 'task',
          required: true,
          where: { organizationId },
          attributes: ['id', 'title', 'priority', 'deadline', 'taskType', 'projectId', 'statusId', 'assigneeId'],
          include: [
            { model: Project, as: 'project', attributes: ['id', 'name', 'status', 'statusId', 'archivedAt'] },
            { model: User, as: 'assignee', attributes: USER_ATTRS },
            { model: TaskStatus, as: 'taskStatus', attributes: ['id', 'name', 'color', 'isCompleted'] },
          ],
        },
      ],
    }),
    TaskDeliverableVersion.findAll({
      where: { organizationId, id: { [Op.in]: rows.map((r) => r.versionId) } },
      include: USER_INCLUDES,
    }),
    findTaskStatusByName(organizationId, 'Under Review'),
    completedStatusIds(organizationId),
  ]);
  const designById = new Map(designs.map((d) => [d.id, d]));
  const versionById = new Map(versions.map((v) => [v.id, v]));

  return rows.flatMap((row) => {
    const design = designById.get(row.id);
    const version = versionById.get(row.versionId);
    if (!design || !version) return [];
    const d = design.toJSON() as any;
    const latest = version.toJSON() as any;
    const t = d.task;
    const projectState = t.project ? projectStateFrom(t.project, completedIds).lifecycle : 'ongoing';
    return [
      {
        id: d.id,
        taskId: d.taskId,
        deliverableId: d.id,
        name: d.name,
        description: d.description,
        requiresApproval: d.requiresApproval,
        deliveryType: latest.deliveryType,
        approvalStatus: latest.approvalStatus,
        // The badge, section and count this design presents now: `approvalStatus` above stays its own decision,
        // preserved as history, even while this overrides the display for an open revision round or a higher level's
        // own live decision on the same version. See `effectiveStatusSql`.
        effectiveApprovalStatus: row.effectiveStatus,
        latestVersionNumber: latest.versionNumber,
        // The task id lets a Drive-stored file get its signed-in download address.
        latestVersion: toVersionJson(version, d.taskId),
        task: {
          id: t.id,
          title: t.title,
          priority: t.priority,
          deadline: t.deadline || null,
          projectId: t.projectId,
          project: t.project ? { id: t.project.id, name: t.project.name } : null,
          projectState,
          assignee: t.assignee || null,
          status: t.taskStatus || null,
          taskType: t.taskType,
        },
        /** Whether this person may decide it now. */
        canDecide: actionable.has(d.id),
        /** A stored "pending" design can be decided only while this is true. */
        inActiveReview:
          d.withdrawnAt == null &&
          latest.approvalStatus === DeliverableApprovalState.PENDING_APPROVAL &&
          !!underReview &&
          t.statusId === underReview.id &&
          projectState === 'ongoing',
        submittedBy: latest.submittedBy,
        submitter: latest.submitter || null,
        submittedAt: latest.submittedAt || latest.createdAt,
        decidedBy: latest.decidedBy,
        decider: latest.decider || null,
        decidedAt: latest.decidedAt,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
      },
    ];
  });
}

export async function listApprovals(
  userRole: Role,
  userId: number,
  organizationId: string,
  query: ApprovalsQuery = {},
): Promise<ApprovalsPageResult> {
  const actionableIds = await decidableDesignIds(userRole, userId, organizationId);
  const scope = await listScope(userRole, userId, organizationId, actionableIds, query.deliveryType);

  // "Today" as the organization sees it; deadlines are plain YYYY-MM-DD dates.
  const organization = await OrganizationSetting.findByPk(organizationId, { attributes: ['timezone'] });
  const timezone = usableTimezone(organization?.timezone);
  const today = dateIn(timezone, new Date());
  // The timezone name stays in JavaScript: PostgreSQL is given only instants and plain dates.
  const recent = dayWindow(timezone, recentSince(today), today);
  const base: Replacements = { ...scope.replacements, today, recentStart: recent.start, recentEnd: recent.end };

  const page = Math.max(1, query.page || 1);
  const limit = Math.min(100, Math.max(1, query.limit || 10));

  const cards = cardConditions(scope);
  const filtered: Replacements = { ...base };
  const filters = filterConditions(scope, query, filtered, timezone);
  const matching = [...scope.conditions, ...filters];
  if (query.status && query.status !== 'ALL') {
    matching.push(`${scope.effectiveStatus} = :status`);
    filtered.status = query.status;
  }
  if (query.card) matching.push(cards[query.card]);

  const [rows, totals, byStatus, cardTotals, projects] = await Promise.all([
    select<PageRow>(
      `SELECT "id", "versionId", "effectiveStatus" FROM (
         SELECT d."id" AS "id", v."id" AS "versionId", ${SUBMITTED_ON} AS "submittedOn",
                t."deadline" AS "deadline", (${scope.actionable}) AS "actionable", ${scope.effectiveStatus} AS "effectiveStatus"
           ${scope.from} ${whereOf(matching)}
       ) listed
       ORDER BY ${orderClause(query.sort ?? 'NEWEST')}
       LIMIT :limit OFFSET :offset`,
      { ...filtered, limit, offset: (page - 1) * limit },
    ),
    select<{ total: number }>(`SELECT COUNT(*)::int AS "total" ${scope.from} ${whereOf(matching)}`, filtered),
    select<{ status: string | null; total: number }>(
      `SELECT ${scope.effectiveStatus} AS "status", COUNT(*)::int AS "total"
         ${scope.from} ${whereOf([...scope.conditions, ...filters])}
        GROUP BY ${scope.effectiveStatus}`,
      filtered,
    ),
    // The cards cover everything this person may see here, whatever the list is filtered to.
    select<ApprovalSummary>(
      `SELECT COUNT(*) FILTER (WHERE ${cards.AWAITING_MY_REVIEW})::int AS "awaitingMyReview",
              COUNT(*) FILTER (WHERE ${cards.DUE_TODAY})::int AS "dueToday",
              COUNT(*) FILTER (WHERE ${cards.OVERDUE})::int AS "overdue",
              COUNT(*) FILTER (WHERE ${cards.RECENTLY_APPROVED})::int AS "recentlyApproved"
         ${scope.from} ${whereOf(scope.conditions)}`,
      base,
    ),
    select<{ id: string; name: string }>(
      `SELECT DISTINCT p."id", p."name" ${scope.from} ${whereOf(scope.conditions)} ORDER BY p."name", p."id"`,
      base,
    ),
  ]);

  const items = await loadItems(userRole, userId, organizationId, rows, new Set(actionableIds));
  await markExpiredFiles(
    organizationId,
    items.map((item) => item.latestVersion as Record<string, unknown> | null),
  );
  await redactIntegrationSources(userRole, userId, organizationId, items);

  const statusCounts: Record<string, number> = { ALL: 0 };
  for (const state of Object.values(DeliverableApprovalState)) statusCounts[state] = 0;
  for (const row of byStatus) {
    statusCounts.ALL += row.total;
    if (row.status) statusCounts[row.status] = row.total;
  }

  const total = totals[0]?.total ?? 0;
  return {
    items,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    summary: cardTotals[0] ?? { awaitingMyReview: 0, dueToday: 0, overdue: 0, recentlyApproved: 0 },
    statusCounts,
    projects,
  };
}

/**
 * The designs waiting for this person's decision, for the dashboard and the Projects page: the Approvals page's
 * "Awaiting my review" card. Nothing is counted or named for someone who may not open that page.
 */
export async function designsAwaitingReview(
  userRole: Role,
  userId: number,
  organizationId: string,
  limit = 1,
): Promise<{ total: number; items: Array<Record<string, unknown>> }> {
  const { getEffectivePermissions } = await import('./effective-permissions.service');
  const held = await getEffectivePermissions(userId, organizationId);
  const holds = (key: string) => (held.get(key) ?? 'NONE') !== 'NONE';
  if (!holds('VIEW_APPROVALS') || !holds('VIEW_TASKS')) return { total: 0, items: [] };
  const result = await listApprovals(userRole, userId, organizationId, {
    card: 'AWAITING_MY_REVIEW',
    deliveryType: AttachmentType.DESIGN,
    sort: 'URGENCY',
    limit,
  });
  return { total: result.pagination.total, items: result.items };
}
