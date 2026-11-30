/**
 * Which subtasks a person may be told about: the one rule every endpoint that returns subtasks, or counts them, applies.
 * It is the rule canViewTask uses to open one. Being a member of a project does not open other people's subtasks. They
 * are open to the Owner and Admins, to those who run the project (its manager, members holding a manager role and
 * co-managers), and to those taking part: the assignee, whoever assigned it, a task member, and, while nobody is
 * assigned, whoever created it. Top-level tasks are not judged here: each endpoint keeps its own rule for those.
 *
 * Every query clause lists what is open, never what is not: a list of exclusions would let a row with an empty column
 * slip through.
 */
import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { TaskMember } from '../models/task-member.model';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { Role } from '../types';
import { coManagedProjectIds } from './project-co-manager.service';

export interface SubtaskScope {
  userId: number;
  /** Projects this person runs: every subtask in them is open. */
  runs: string[];
  /** Tasks they were made a member of. */
  memberTaskIds: string[];
  /** Projects they run or belong to, whose top-level tasks they may open. */
  memberProjectIds: string[];
}

export interface SubtaskFacts {
  id: string;
  parentTaskId: string | null;
  projectId: string;
  assigneeId: number | null;
  assignedBy: number | null;
  createdBy: number | null;
}

/** The columns `mayOpenSubtask` reads. */
export const SUBTASK_ACCESS_ATTRIBUTES = ['id', 'parentTaskId', 'projectId', 'assigneeId', 'assignedBy', 'createdBy'];

const MANAGING_ROLES = new Set(['OWNER', 'MANAGER']);

/** Null means every subtask is open: the Owner and Admins. */
export async function subtaskScope(
  userRole: Role,
  userId: number,
  organizationId: string,
): Promise<SubtaskScope | null> {
  if (userRole === Role.OWNER || userRole === Role.ADMIN) return null;
  const [managed, memberships, coManaged, taskMemberships] = await Promise.all([
    Project.findAll({ where: { organizationId, managerId: userId }, attributes: ['id'] }),
    ProjectMember.findAll({ where: { organizationId, userId }, attributes: ['projectId', 'roleInProject'] }),
    coManagedProjectIds(organizationId, userId),
    TaskMember.findAll({ where: { userId }, attributes: ['taskId'] }),
  ]);
  const runs = new Set<string>([...managed.map((p) => p.id), ...coManaged]);
  for (const membership of memberships) {
    if (MANAGING_ROLES.has(String(membership.roleInProject ?? '').toUpperCase())) runs.add(membership.projectId);
  }
  return {
    userId,
    runs: [...runs],
    memberTaskIds: taskMemberships.map((m) => m.taskId),
    memberProjectIds: [...new Set([...runs, ...memberships.map((m) => m.projectId)])],
  };
}

export function mayOpenSubtask(scope: SubtaskScope | null, task: SubtaskFacts): boolean {
  if (!scope || !task.parentTaskId) return true;
  return (
    scope.runs.includes(task.projectId) ||
    task.assigneeId === scope.userId ||
    task.assignedBy === scope.userId ||
    (task.assigneeId === null && task.createdBy === scope.userId) ||
    scope.memberTaskIds.includes(task.id)
  );
}

function takingPartClauses(scope: SubtaskScope): any[] {
  const clauses: any[] = [
    { assigneeId: scope.userId },
    { assignedBy: scope.userId },
    { assigneeId: null, createdBy: scope.userId, parentTaskId: { [Op.ne]: null } },
  ];
  if (scope.memberTaskIds.length > 0) clauses.push({ id: { [Op.in]: scope.memberTaskIds } });
  return clauses;
}

/** Top-level tasks, and the subtasks that are open. For use under Op.or. */
export function openSubtaskClauses(scope: SubtaskScope): any[] {
  return [{ parentTaskId: null }, ...takingPartClauses(scope), { projectId: { [Op.in]: scope.runs } }];
}

/** The parent tasks that may be shown for context. For use under Op.or. */
export function openParentClauses(scope: SubtaskScope): any[] {
  return [...takingPartClauses(scope), { projectId: { [Op.in]: scope.memberProjectIds } }];
}

/** A task query's `where`, narrowed so that it returns no subtask the person may not open. */
export function onlyOpenSubtasks(where: any, scope: SubtaskScope | null): any {
  if (!scope) return where;
  const existing = where[Op.and];
  const and = existing === undefined ? [] : Array.isArray(existing) ? existing : [existing];
  return { ...where, [Op.and]: [...and, { [Op.or]: openSubtaskClauses(scope) }] };
}

/** The same rule for raw SQL, about a "tasks" row with this alias. */
export function openSubtaskSql(alias: string, scope: SubtaskScope) {
  const either = [
    `${alias}."parentTaskId" IS NULL`,
    `${alias}."assigneeId" = :subtaskViewer`,
    `${alias}."assignedBy" = :subtaskViewer`,
    `(${alias}."assigneeId" IS NULL AND ${alias}."createdBy" = :subtaskViewer)`,
  ];
  const replacements: Record<string, unknown> = { subtaskViewer: scope.userId };
  if (scope.runs.length > 0) {
    either.push(`${alias}."projectId" IN (:subtaskRuns)`);
    replacements.subtaskRuns = scope.runs;
  }
  if (scope.memberTaskIds.length > 0) {
    either.push(`${alias}."id" IN (:subtaskMemberOf)`);
    replacements.subtaskMemberOf = scope.memberTaskIds;
  }
  return { sql: `(${either.join(' OR ')})`, replacements };
}

/**
 * Every task a person may open, for raw SQL about a "tasks" row with this alias: the rule `canViewTask` applies. A
 * top-level task opens to those who run or belong to its project, or who are taking part in it. A subtask follows the
 * rule above. The two branches are kept apart so that no top-level task is ever open by way of the subtask rule.
 */
export function openTaskSql(alias: string, scope: SubtaskScope) {
  const replacements: Record<string, unknown> = { subtaskViewer: scope.userId };
  const taking = [
    `${alias}."assigneeId" = :subtaskViewer`,
    `${alias}."assignedBy" = :subtaskViewer`,
  ];
  const memberOf = scope.memberTaskIds.length > 0 ? `${alias}."id" IN (:subtaskMemberOf)` : null;
  if (memberOf) replacements.subtaskMemberOf = scope.memberTaskIds;

  const topLevel = [...taking];
  if (memberOf) topLevel.push(memberOf);
  if (scope.memberProjectIds.length > 0) {
    topLevel.push(`${alias}."projectId" IN (:taskMemberProjects)`);
    replacements.taskMemberProjects = scope.memberProjectIds;
  }

  const subtask = [...taking, `(${alias}."assigneeId" IS NULL AND ${alias}."createdBy" = :subtaskViewer)`];
  if (memberOf) subtask.push(memberOf);
  if (scope.runs.length > 0) {
    subtask.push(`${alias}."projectId" IN (:subtaskRuns)`);
    replacements.subtaskRuns = scope.runs;
  }

  return {
    sql: `((${alias}."parentTaskId" IS NULL AND (${topLevel.join(' OR ')}))
      OR (${alias}."parentTaskId" IS NOT NULL AND (${subtask.join(' OR ')})))`,
    replacements,
  };
}

/**
 * How many subtasks of each of these parents are open to the person, and how many of those are completed. One query. The
 * others are not counted, so the numbers reveal nothing about them.
 */
export async function openSubtaskTotals(
  organizationId: string,
  parentIds: string[],
  scope: SubtaskScope | null,
): Promise<Map<string, { total: number; completed: number }>> {
  const totals = new Map<string, { total: number; completed: number }>();
  if (parentIds.length === 0) return totals;
  const rows = await Task.findAll({
    where: onlyOpenSubtasks({ organizationId, parentTaskId: { [Op.in]: parentIds } }, scope),
    attributes: ['id', 'parentTaskId'],
    include: [{ model: TaskStatus, as: 'taskStatus', attributes: ['isCompleted'] }],
  });
  for (const row of rows) {
    const entry = totals.get(row.parentTaskId as string) ?? { total: 0, completed: 0 };
    entry.total += 1;
    if ((row.toJSON() as any).taskStatus?.isCompleted) entry.completed += 1;
    totals.set(row.parentTaskId as string, entry);
  }
  return totals;
}

/**
 * Whether an entry in a parent task's history may be shown. Entries about a subtask carry its id and title. Those who run
 * the project see them all, including for subtasks since deleted; anyone else only for a subtask they may open.
 */
export function mayReadHistoryEntry(
  scope: SubtaskScope | null,
  parentProjectId: string,
  details: unknown,
  subtasks: Map<string, SubtaskFacts>,
): boolean {
  const subtaskId = (details as { subtaskId?: unknown } | null)?.subtaskId;
  if (!scope || typeof subtaskId !== 'string') return true;
  if (scope.runs.includes(parentProjectId)) return true;
  const subtask = subtasks.get(subtaskId);
  return !!subtask && mayOpenSubtask(scope, subtask);
}

/** For lists across many tasks: the ids of history entries naming a subtask this person may not be told about. */
export async function hiddenHistoryIds(organizationId: string, scope: SubtaskScope | null): Promise<string[]> {
  if (!scope) return [];
  const open = openSubtaskSql('s', scope);
  const runsParent =
    scope.runs.length > 0
      ? 'AND NOT EXISTS (SELECT 1 FROM "tasks" p WHERE p."id" = l."taskId" AND p."projectId" IN (:subtaskRuns))'
      : '';
  const rows = await sequelize.query<{ id: string }>(
    `SELECT l."id" FROM "task_activity_logs" l
      WHERE l."organizationId" = :organizationId AND l."details"->>'subtaskId' IS NOT NULL ${runsParent}
        AND NOT EXISTS (
          SELECT 1 FROM "tasks" s WHERE s."id"::text = l."details"->>'subtaskId' AND ${open.sql})`,
    { replacements: { organizationId, ...open.replacements }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
}

/**
 * Organization events recording that a subtask was deleted, which keep its title. Only events written since they started
 * saying that the task was a subtask can be told apart.
 */
export async function hiddenDeletionEventIds(organizationId: string, scope: SubtaskScope | null): Promise<string[]> {
  if (!scope) return [];
  const outsideRuns =
    scope.runs.length > 0 ? 'AND (e."projectId" IS NULL OR e."projectId" NOT IN (:subtaskRuns))' : '';
  const rows = await sequelize.query<{ id: string }>(
    `SELECT e."id" FROM "activity_events" e
      WHERE e."organizationId" = :organizationId AND e."action" = 'TASK_DELETED'
        AND e."details"->>'isSubtask' = 'true'
        AND e."userId" IS DISTINCT FROM :subtaskViewer
        AND (e."details"->>'assigneeId') IS DISTINCT FROM :viewerText
        AND (e."details"->>'assignedBy') IS DISTINCT FROM :viewerText
        ${outsideRuns}`,
    {
      replacements: {
        organizationId,
        subtaskViewer: scope.userId,
        viewerText: String(scope.userId),
        subtaskRuns: scope.runs,
      },
      type: QueryTypes.SELECT,
    },
  );
  return rows.map((row) => row.id);
}

const INTEGRATED_FROM = 'Integrated from subtask "';
export const INTEGRATED_FROM_HIDDEN = 'Integrated from a subtask';

/**
 * A design copied from a subtask is described by that subtask's title. This replaces the description for someone who may
 * not open the source. Nothing is looked up unless a design carries such a description.
 */
export async function redactIntegrationSources(
  userRole: Role,
  userId: number,
  organizationId: string,
  designs: Array<Record<string, unknown>>,
): Promise<void> {
  if (userRole === Role.OWNER || userRole === Role.ADMIN) return;
  const copied = designs.filter((d) => String(d.description ?? '').startsWith(INTEGRATED_FROM));
  if (copied.length === 0) return;

  const { TaskIntegration } = await import('../models/task-integration.model');
  const [scope, links] = await Promise.all([
    subtaskScope(userRole, userId, organizationId),
    TaskIntegration.findAll({
      where: { organizationId, deliverableId: { [Op.in]: copied.map((d) => d.id as string) } },
      attributes: ['deliverableId', 'subtaskId'],
    }),
  ]);
  const sources = await Task.findAll({
    where: { organizationId, id: { [Op.in]: links.map((l) => l.subtaskId) } },
    attributes: SUBTASK_ACCESS_ATTRIBUTES,
  });
  const byId = new Map(sources.map((s) => [s.id, s as unknown as SubtaskFacts]));
  const sourceOf = new Map(links.map((l) => [l.deliverableId, byId.get(l.subtaskId)]));
  for (const design of copied) {
    const source = sourceOf.get(design.id as string);
    if (!source || !mayOpenSubtask(scope, source)) design.description = INTEGRATED_FROM_HIDDEN;
  }
}
