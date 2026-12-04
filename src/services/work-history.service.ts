/**
 * The history of one task or subtask: who it was assigned to, every submitted version of its designs with each decision made
 * on it, and the revisions asked for. It is read from the stored records only, so reassigning the work changes none of it.
 *
 * A subtask's design has one history, whichever page it is read from: the subtask's versions, each with the decisions made
 * on the subtask and on the parent task. People who may not open the subtask get the parent's part of it.
 *
 * Someone the work was taken from gets a smaller answer: their own versions, and the decisions on those.
 */
import { Op } from 'sequelize';
import { Task } from '../models/task.model';
import { TaskActivityLog } from '../models/task-activity-log.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { TaskIntegration } from '../models/task-integration.model';
import { User } from '../models/user.model';
import { DeliverableApprovalState, Role, TaskActivityAction } from '../types';
import { TaskAccessContext, TaskAuthorizationService } from './task-authorization.service';
import { RevisionEntry, revisionEntriesByTask } from './revision-ledger';
import { assignablePeople, assignmentRights, mayReviseWhole } from './task-revision.service';
import { mayOpenSubtask, subtaskScope } from './task-visibility';

const taskAuthorization = new TaskAuthorizationService();

export interface Person {
  id: number | null;
  name: string;
}

/** Someone who no longer has an account. Their part of the history stays. */
const FORMER_MEMBER = 'Former member';

export interface HistoryDecision {
  /** Where it was made: on this task's own review, or on the review of the parent task the design went on to. */
  stage: 'TASK' | 'SUBTASK' | 'PARENT';
  decision: string;
  by: Person | null;
  at: Date;
  comment: string | null;
}

export interface HistoryVersion {
  versionId: string;
  deliverableId: string;
  taskId: string;
  versionNumber: number;
  originalName: string;
  madeBy: Person | null;
  submittedBy: Person | null;
  submittedAt: Date | null;
  decisions: HistoryDecision[];
}

export interface HistoryDesign {
  /** The design's one identity: the subtask's own design for one that came from a subtask. */
  canonicalDeliverableId: string;
  name: string;
  versions: HistoryVersion[];
  revisions: Array<{
    round: number;
    versionNumber: number | null;
    requestedBy: Person | null;
    at: Date;
    assignee: Person | null;
    /** Who had the work just before this round, when it changed hands with the request. Null when it was kept. */
    previousAssignee: Person | null;
    feedback: string | null;
    instructions: string | null;
  }>;
}

export interface WorkHistory {
  taskId: string;
  title: string;
  /** True for someone who no longer has the work: only their own contributions are here. */
  ownContributionsOnly: boolean;
  currentAssignee: Person | null;
  originalContributor: Person | null;
  latestContributor: Person | null;
  canReassign: boolean;
  canRequestRevision: boolean;
  assignees: Array<{ id: number; name: string }>;
  assignments: Array<{ at: Date; by: Person | null; from: Person | null; to: Person | null }>;
  /** Submissions and decisions of the work as a whole, which tasks without designs have too. */
  reviews: Array<{ kind: string; at: Date; by: Person | null; comment: string | null }>;
  revisions: HistoryDesign['revisions'];
  designs: HistoryDesign[];
}

type Details = Record<string, unknown>;
const detailsOf = (log: TaskActivityLog): Details => (log.details ?? {}) as Details;
const idIn = (value: unknown): number | null => (typeof value === 'number' ? value : null);

const DECISION_ACTIONS: Partial<Record<TaskActivityAction, string>> = {
  [TaskActivityAction.DELIVERABLE_APPROVED]: DeliverableApprovalState.APPROVED,
  [TaskActivityAction.DELIVERABLE_REJECTED]: DeliverableApprovalState.REJECTED,
  [TaskActivityAction.DELIVERABLE_CHANGES_REQUESTED]: DeliverableApprovalState.CHANGES_REQUESTED,
};

/** Names for the ids met while reading. A name kept with the record of someone since removed is used for that record. */
async function nameLookup(organizationId: string, ids: Array<number | null>) {
  const wanted = [...new Set(ids.filter((id): id is number => id !== null))];
  const users = wanted.length > 0 ? await User.findAll({ where: { organizationId, id: { [Op.in]: wanted } }, attributes: ['id', 'name'] }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return {
    person: (id: number | null): Person | null => (id === null ? null : { id, name: names.get(id) ?? FORMER_MEMBER }),
    actor: (log: TaskActivityLog): Person => {
      const former = detailsOf(log).formerActorName;
      return typeof former === 'string' ? { id: null, name: former } : { id: log.userId, name: names.get(log.userId) ?? FORMER_MEMBER };
    },
  };
}
type Names = Awaited<ReturnType<typeof nameLookup>>;

/** One design's versions on one task, with the decisions made there. */
function versionsOf(
  design: TaskDeliverable,
  versions: TaskDeliverableVersion[],
  logs: TaskActivityLog[],
  names: Names,
  stage: HistoryDecision['stage'],
): HistoryVersion[] {
  return versions
    .filter((v) => v.deliverableId === design.id && v.submittedAt !== null)
    .sort((a, b) => a.versionNumber - b.versionNumber)
    .map((v) => {
      const own = logs.filter((l) => l.taskId === design.taskId && detailsOf(l).versionId === v.id);
      const decisions: HistoryDecision[] = own.flatMap((l) => {
        const decision = DECISION_ACTIONS[l.action];
        if (!decision) return [];
        const comment = detailsOf(l).decisionComment;
        return [{ stage, decision, by: names.actor(l), at: l.createdAt, comment: typeof comment === 'string' ? comment : null }];
      });
      // Records older than the history log carry their decision on the version itself.
      if (decisions.length === 0 && v.decidedAt !== null && v.approvalStatus !== null) {
        decisions.push({ stage, decision: v.approvalStatus, by: names.person(v.decidedBy), at: v.decidedAt, comment: v.decisionComment });
      }
      const submission = own.find((l) => l.action === TaskActivityAction.DELIVERABLE_UPLOADED);
      const submitter = submission ? names.actor(submission) : names.person(v.submittedBy);
      // Removing an account hands its files to someone else, but the submission record still says who made the version.
      const recorded = submission ? idIn(detailsOf(submission).uploadedBy) : null;
      const madeBy =
        submission && submitter?.id === null && (recorded === null || recorded === idIn(detailsOf(submission).formerActorId))
          ? submitter
          : names.person(recorded ?? v.uploadedBy);
      return {
        versionId: v.id,
        deliverableId: design.id,
        taskId: design.taskId,
        versionNumber: v.versionNumber,
        originalName: v.originalName,
        madeBy,
        submittedBy: submitter,
        submittedAt: v.submittedAt,
        decisions,
      };
    });
}

const byTime = (a: { at: Date }, b: { at: Date }) => new Date(a.at).getTime() - new Date(b.at).getTime();

function revisionRows(entries: RevisionEntry[], names: Names): HistoryDesign['revisions'] {
  return entries.map((e) => ({
    round: e.round,
    versionNumber: e.versionNumber,
    requestedBy: e.formerActor ? { id: null, name: e.formerActor } : names.person(e.by),
    at: e.at,
    assignee: names.person(e.assigneeId),
    // Null when the work was kept with the same person: nothing changed hands to say.
    previousAssignee: e.previousAssigneeId !== null && e.previousAssigneeId !== e.assigneeId ? names.person(e.previousAssigneeId) : null,
    feedback: e.feedback,
    instructions: e.instructions,
  }));
}

export async function getWorkHistory(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<WorkHistory> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  const task = ctx.task!;
  const mayView = taskAuthorization.canViewTask(ctx) || ctx.parentAssignee === true;
  if (!mayView && !ctx.isProjectMember) throw new Error('Forbidden');

  const ownDesigns = await TaskDeliverable.findAll({
    where: { organizationId, taskId },
    order: [['sortOrder', 'ASC'], ['createdAt', 'ASC']],
  });
  const ownVersions = await TaskDeliverableVersion.findAll({
    where: { organizationId, deliverableId: { [Op.in]: ownDesigns.map((d) => d.id) } },
  });

  // The same design on the other side: the subtask it came from, and the parent tasks it went to.
  const links = await TaskIntegration.findAll({
    where: { organizationId, [Op.or]: [{ parentTaskId: taskId }, { subtaskId: taskId }] },
    order: [['createdAt', 'ASC']],
  });
  const otherVersionIds = links.map((l) => (l.parentTaskId === taskId ? l.sourceVersionId : null)).filter((id): id is string => !!id);
  const sourceVersions = otherVersionIds.length > 0
    ? await TaskDeliverableVersion.findAll({ where: { organizationId, id: { [Op.in]: otherVersionIds } }, attributes: ['id', 'deliverableId'] })
    : [];
  const otherDesignIds = [
    ...new Set([
      ...sourceVersions.map((v) => v.deliverableId),
      ...links.filter((l) => l.subtaskId === taskId).map((l) => l.deliverableId),
    ]),
  ];
  const otherDesigns = otherDesignIds.length > 0
    ? await TaskDeliverable.findAll({ where: { organizationId, id: { [Op.in]: otherDesignIds } } })
    : [];
  const otherVersions = otherDesigns.length > 0
    ? await TaskDeliverableVersion.findAll({ where: { organizationId, deliverableId: { [Op.in]: otherDesigns.map((d) => d.id) } } })
    : [];

  const taskIds = [...new Set([taskId, ...otherDesigns.map((d) => d.taskId)])];
  const [logs, entries, relatedTasks, scope] = await Promise.all([
    TaskActivityLog.findAll({ where: { organizationId, taskId: { [Op.in]: taskIds } }, order: [['createdAt', 'ASC']] }),
    revisionEntriesByTask(organizationId, taskIds),
    Task.findAll({ where: { organizationId, id: { [Op.in]: taskIds } } }),
    subtaskScope(userRole, userId, organizationId),
  ]);
  const versions = [...ownVersions, ...otherVersions];
  const names = await nameLookup(organizationId, [
    task.assigneeId,
    ...logs.flatMap((l) => {
      const d = detailsOf(l);
      return [l.userId, idIn(d.old), idIn(d.new), idIn(d.uploadedBy), idIn(d.contributorId), idIn(d.fromAssigneeId)];
    }),
    ...[...entries.values()].flat().flatMap((e) => [e.by, e.assigneeId, e.previousAssigneeId]),
    ...versions.flatMap((v) => [v.uploadedBy, v.submittedBy, v.decidedBy]),
  ]);
  // A subtask's own part of the history is for those who may open it, and for the person its parent is assigned to.
  const mayReadSubtask = (id: string) => {
    const subtask = relatedTasks.find((t) => t.id === id);
    return !!subtask && (mayOpenSubtask(scope, subtask) || ctx.isAssignee);
  };

  // A design never submitted has no history yet, and its name is its author's alone.
  const designs: HistoryDesign[] = ownDesigns.map((design) => {
    const here = versionsOf(design, ownVersions, logs, names, task.parentTaskId ? 'SUBTASK' : 'TASK');
    const fromSubtask = links.filter((l) => l.parentTaskId === taskId && l.deliverableId === design.id);
    const sourceId = sourceVersions.find((v) => v.id === fromSubtask[fromSubtask.length - 1]?.sourceVersionId)?.deliverableId;
    const source = otherDesigns.find((d) => d.id === sourceId);

    if (source && mayReadSubtask(source.taskId)) {
      return merge(source, versionsOf(source, otherVersions, logs, names, 'SUBTASK'), [{ design, versions: here }]);
    }
    if (source) {
      return { canonicalDeliverableId: source.id, name: design.name, versions: here.map(asParentStage), revisions: [] };
    }
    const onParent = otherDesigns
      .filter((d) => links.some((l) => l.subtaskId === taskId && l.deliverableId === d.id && ownVersions.some((v) => v.id === l.sourceVersionId && v.deliverableId === design.id)))
      .map((d) => ({ design: d, versions: versionsOf(d, otherVersions, logs, names, 'PARENT') }));
    return merge(design, here, onParent);
  }).filter((design) => design.versions.length > 0);

  /** The design's own versions, each with the decisions its parent records received, then any made only on the parent. */
  function merge(
    canonical: TaskDeliverable,
    own: HistoryVersion[],
    records: Array<{ design: TaskDeliverable; versions: HistoryVersion[] }>,
  ): HistoryDesign {
    const result = own.map((v) => ({ ...v, decisions: [...v.decisions] }));
    const onlyOnParent: HistoryVersion[] = [];
    for (const record of records) {
      const of = links.filter((l) => l.deliverableId === record.design.id);
      for (const version of record.versions) {
        const link = of.find((l) => l.id === version.versionId) ?? (version.versionNumber === 1 ? of[0] : undefined);
        const match = result.find((v) => v.versionId === link?.sourceVersionId);
        const atParent = asParentStage(version);
        if (match) match.decisions.push(...atParent.decisions);
        else onlyOnParent.push(atParent);
      }
    }
    for (const version of result) version.decisions.sort(byTime);
    return {
      canonicalDeliverableId: canonical.id,
      name: canonical.name,
      versions: [...result, ...onlyOnParent],
      revisions: revisionRows((entries.get(canonical.taskId) ?? []).filter((e) => e.deliverableId === canonical.id), names),
    };
  }

  const ownLogs = logs.filter((l) => l.taskId === taskId);
  const assignments = ownLogs
    .filter((l) => (l.action === TaskActivityAction.ASSIGNED || l.action === TaskActivityAction.OWNER_CHANGED) && detailsOf(l).field === 'assigneeId')
    .map((l) => ({
      at: l.createdAt,
      by: names.actor(l),
      from: names.person(idIn(detailsOf(l).old)),
      to: names.person(idIn(detailsOf(l).new)),
    }));

  if (!mayView) return contributorView(ctx, task, designs, assignments);

  const reviews = ownLogs.flatMap((l) => {
    const d = detailsOf(l);
    const kind = d.transition;
    if (kind !== 'SUBMITTED_FOR_REVIEW' && kind !== 'REJECTED' && kind !== 'APPROVED') return [];
    return [{ kind: String(kind), at: l.createdAt, by: names.actor(l), comment: typeof d.reason === 'string' ? d.reason : null }];
  });
  const made = designs.flatMap((d) => d.versions).filter((v) => v.submittedAt !== null)
    .sort((a, b) => new Date(a.submittedAt!).getTime() - new Date(b.submittedAt!).getTime());
  const submissions = reviews.filter((r) => r.kind === 'SUBMITTED_FOR_REVIEW');
  const rights = ctx.projectCompleted || ctx.projectArchived
    ? { allowed: false, managesTask: false, parentAssignee: false }
    : await assignmentRights(userRole, userId, organizationId, task);
  return {
    taskId,
    title: task.title,
    ownContributionsOnly: false,
    currentAssignee: names.person(task.assigneeId ?? null),
    // Work without designs is contributed by whoever submitted it.
    originalContributor: made[0]?.madeBy ?? submissions[0]?.by ?? null,
    latestContributor: made[made.length - 1]?.madeBy ?? submissions[submissions.length - 1]?.by ?? null,
    // The subtask edit that reassigns it answers with its details, so it is for those who may open it.
    canReassign: rights.allowed && mayOpenSubtask(scope, task),
    canRequestRevision: await mayReviseWhole(organizationId, task, rights),
    assignees: await assignablePeople(userRole, userId, organizationId, task, rights),
    assignments,
    reviews,
    revisions: revisionRows((entries.get(taskId) ?? []).filter((e) => e.deliverableId === null), names),
    designs,
  };
}

const asParentStage = (version: HistoryVersion): HistoryVersion => ({
  ...version,
  decisions: version.decisions.map((d) => ({ ...d, stage: 'PARENT' as const })),
});

/** A former assignee: their own versions with the decisions on them, and when they had the work. Nothing later. */
function contributorView(
  ctx: TaskAccessContext,
  task: Task,
  designs: HistoryDesign[],
  assignments: WorkHistory['assignments'],
): WorkHistory {
  const mine = designs
    .map((d) => ({
      ...d,
      versions: d.versions.filter(
        (v) => v.taskId === task.id && (v.madeBy?.id === ctx.userId || v.submittedBy?.id === ctx.userId),
      ),
      revisions: [],
    }))
    .filter((d) => d.versions.length > 0);
  const held = assignments.filter((a) => a.to?.id === ctx.userId || a.from?.id === ctx.userId);
  if (mine.length === 0 && held.length === 0) throw new Error('Forbidden');
  return {
    taskId: task.id,
    title: task.title,
    ownContributionsOnly: true,
    currentAssignee: null,
    originalContributor: null,
    latestContributor: null,
    canReassign: false,
    canRequestRevision: false,
    assignees: [],
    // Who else had the work is not theirs to know.
    assignments: held.map((a) => ({
      at: a.at,
      by: a.by,
      from: a.from?.id === ctx.userId ? a.from : null,
      to: a.to?.id === ctx.userId ? a.to : null,
    })),
    reviews: [],
    revisions: [],
    designs: mine,
  };
}
