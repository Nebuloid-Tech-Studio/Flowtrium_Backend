import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { TaskComment } from '../models/task-comment.model';
import { completedStatusIds, projectStateFrom } from './project-state';
import {
  OVERDUE_REMINDER_DAYS,
  reminderKey,
  reminderKeyFor,
  reminderStage,
  reminderText,
} from './deadline-reminder-rules';
import {
  Notice,
  ParentContextType,
  ValueChange,
  compose,
  enumLabel,
  formatDay,
  safeNotice,
} from './notification-messages';
import { actorName } from './notification-actor';
import {
  organizationOwnerIds,
  projectTeamIds,
  reviewerIds,
  taskViewerIds,
} from './notification-audience';
import { accessChecker } from './notification-access';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import { User } from '../models/user.model';
import { TaskStatus } from '../models/task-status.model';
import { Notification } from '../models/notification.model';
import { OrganizationSetting } from '../models/organization.model';
import { notify, mutedRecipients } from './notification.service';

async function loadTask(organizationId: string, taskId: string) {
  const task = await Task.findOne({
    where: { id: taskId, organizationId },
    attributes: ['id', 'title', 'assigneeId', 'assignedBy', 'projectId', 'parentTaskId'],
    include: [{ model: Project, as: 'project', attributes: ['id', 'name', 'managerId'] }],
  });
  return task ? (task.toJSON() as any) : null;
}

// Every function here is best-effort: a failed notification must never break the action itself.
async function safely(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    console.error('Failed to send notification:', err);
  }
}

type Delivery = Omit<Parameters<typeof notify>[0], 'title' | 'message'>;

/**
 * Sends a notice about a task that may have a parent. Being able to open a subtask does not open its parent, so the
 * parent is named only to recipients who may open it; the others get the same notice without it.
 */
async function notifyWithParent(
  // Only these kinds may name a parent: the list re-checks access to it for them when they are read.
  delivery: Delivery & { type: ParentContextType },
  parentTaskId: string | null | undefined,
  word: (parent: string | null) => Notice,
): Promise<void> {
  const { organizationId } = delivery;
  const parent = parentTaskId
    ? await Task.findOne({ where: { id: parentTaskId, organizationId }, attributes: ['id', 'title'] })
    : null;
  if (!parent) {
    await notify({ ...delivery, ...word(null) });
    return;
  }
  const recipients = [...new Set(delivery.recipients)].filter((id): id is number => typeof id === 'number');
  const checker = accessChecker(organizationId);
  const access = await Promise.all(
    recipients.map((userId) =>
      checker.check({ userId }, { type: delivery.type, taskId: parentTaskId as string, projectId: null }),
    ),
  );
  for (const named of [true, false]) {
    const group = recipients.filter((_, index) => access[index].readable === named);
    if (group.length > 0) await notify({ ...delivery, recipients: group, ...word(named ? parent.title : null) });
  }
}

export function notifyTaskAssigned(organizationId: string, taskId: string, assigneeId: number, actorId: number) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    const actor = await actorName(organizationId, actorId);
    await notifyWithParent(
      {
        organizationId,
        recipients: [assigneeId],
        actorId,
        type: 'TASK_ASSIGNED',
        taskId,
        projectId: task.projectId,
      },
      task.parentTaskId,
      (parent) =>
        task.parentTaskId
          ? compose.subtaskAssigned({ actor, subtask: task.title, parent, project: task.project?.name })
          : compose.taskAssigned({ actor, task: task.title, project: task.project?.name }),
    );
  });
}

/**
 * Tells someone a subtask was given to them. The subtask's own id is the notification's task, so the notifications list
 * can route to the subtask and find its parent. Reuses the task-assignment type, so muting still applies.
 */
export function notifySubtaskAssigned(organizationId: string, subtaskId: string, assigneeId: number, actorId: number) {
  return safely(async () => {
    const subtask = await Task.findOne({
      where: { id: subtaskId, organizationId, parentTaskId: { [Op.ne]: null } },
      attributes: ['id', 'title', 'projectId', 'parentTaskId'],
      include: [{ model: Project, as: 'project', attributes: ['id', 'name'] }],
    });
    if (!subtask || !subtask.parentTaskId) return;
    const project = (subtask as unknown as { project?: { name?: string } }).project?.name;
    const actor = await actorName(organizationId, actorId);
    await notifyWithParent(
      {
        organizationId,
        recipients: [assigneeId],
        actorId,
        type: 'TASK_ASSIGNED',
        taskId: subtask.id,
        projectId: subtask.projectId,
      },
      subtask.parentTaskId,
      (parent) => compose.subtaskAssigned({ actor, subtask: subtask.title, parent, project }),
    );
  });
}

export interface ReviewRound {
  /** How many designs this submission published. */
  designs?: number;
  /** The work had been sent back for revision before this submission. */
  resubmitted?: boolean;
  /** An earlier approval passed it on, and it now waits for this stage. */
  finalStage?: boolean;
}

/** Tells the people who can approve, once per submission however many designs it carries. */
export function notifyReviewRequested(organizationId: string, taskId: string, actorId: number, round: ReviewRound = {}) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    const actor = await actorName(organizationId, actorId);
    await notifyWithParent(
      {
        organizationId,
        recipients: await reviewerIds(organizationId, task, round.finalStage ? 'owner' : 'manager'),
        actorId,
        type: 'REVIEW_REQUESTED',
        taskId,
        projectId: task.projectId,
      },
      task.parentTaskId,
      (parent) =>
        compose.reviewRequested({ actor, task: task.title, project: task.project?.name, parent, ...round }),
    );
  });
}

export function notifyTaskDecision(
  organizationId: string,
  taskId: string,
  actorId: number,
  decision: 'APPROVED' | 'REJECTED' | 'REOPENED',
  reason?: string | null,
) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    const type = ({ APPROVED: 'TASK_APPROVED', REJECTED: 'TASK_REJECTED', REOPENED: 'TASK_REOPENED' } as const)[decision];
    const wording = compose.taskDecision({
      actor: await actorName(organizationId, actorId),
      task: task.title,
      project: task.project?.name,
      decision,
      feedback: reason,
    });
    await notify({
      organizationId,
      // A revision is the assignee's to act on; completion and reopening also concern the project's manager.
      recipients: [task.assigneeId, task.assignedBy, ...(decision === 'REJECTED' ? [] : [task.project?.managerId])],
      actorId,
      type,
      ...wording,
      taskId,
      projectId: task.projectId,
    });
  });
}

/** Everyone who can open the task, for @mentions. A subtask is not open to every project member. */
export async function taskAudience(organizationId: string, taskId: string): Promise<{ id: number; name: string }[]> {
  const ids = await taskViewerIds(organizationId, taskId);
  if (ids.size === 0) return [];
  const users = await User.findAll({
    where: { id: [...ids], organizationId, status: 'ACTIVE' },
    attributes: ['id', 'name'],
    order: [['name', 'ASC']],
  });
  return users.map((u) => ({ id: u.id, name: u.name }));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The people named in a comment as "@Full Name", or "@FirstName" when only one person
 * who can see the task has that first name.
 */
export function findMentions(comment: string, audience: { id: number; name: string }[]): number[] {
  const found = new Set<number>();
  const byFirstName = new Map<string, { id: number; name: string }[]>();
  for (const person of audience) {
    const first = person.name.trim().split(/\s+/)[0].toLowerCase();
    byFirstName.set(first, [...(byFirstName.get(first) ?? []), person]);
  }
  for (const person of audience) {
    const full = new RegExp(`@${escapeRegExp(person.name.trim())}(?![\\p{L}\\p{N}])`, 'iu');
    if (full.test(comment)) {
      found.add(person.id);
      continue;
    }
    const first = person.name.trim().split(/\s+/)[0];
    const short = new RegExp(`@${escapeRegExp(first)}(?![\\p{L}\\p{N}])`, 'iu');
    if (byFirstName.get(first.toLowerCase())?.length === 1 && short.test(comment)) {
      found.add(person.id);
    }
  }
  return [...found];
}

/**
 * People @mentioned get a "mentioned you" notice. Otherwise a comment reaches those following the task: its assignee,
 * whoever assigned it, the project's manager and anyone who has commented on it (there are no threaded replies, so this
 * is how an answer reaches the person it answers).
 */
export function notifyCommentAdded(organizationId: string, taskId: string, actorId: number, comment: string) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    const mentioned = comment.includes('@')
      ? findMentions(comment, await taskAudience(organizationId, taskId)).filter((id) => id !== actorId)
      : [];
    const actor = await actorName(organizationId, actorId);
    if (mentioned.length > 0) {
      await notify({
        organizationId,
        recipients: mentioned,
        actorId,
        type: 'MENTION',
        ...compose.mention({ actor, task: task.title, comment }),
        taskId,
        projectId: task.projectId,
      });
    }
    const earlier = await TaskComment.findAll({ where: { organizationId, taskId }, attributes: ['userId'] });
    await notify({
      organizationId,
      recipients: [
        task.assigneeId,
        task.assignedBy,
        task.project?.managerId,
        ...earlier.map((c) => c.userId),
      ].filter((id) => !mentioned.includes(id as number)),
      actorId,
      type: 'COMMENT_ADDED',
      ...compose.comment({ actor, task: task.title, comment }),
      taskId,
      projectId: task.projectId,
    });
  });
}

/** A comment pinned on a submitted design. The comment, the design and its file name stay on the design page. */
export function notifyDesignComment(organizationId: string, taskId: string, actorId: number, uploaderId: number) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    await notify({
      organizationId,
      recipients: [uploaderId, task.assigneeId],
      actorId,
      type: 'DESIGN_COMMENT',
      ...compose.designComment({ actor: await actorName(organizationId, actorId), task: task.title }),
      taskId,
      projectId: task.projectId,
    });
  });
}

/** The uploader and the assignee hear every decision on a design; one person who is both hears it once. */
export function notifyDesignDecision(
  organizationId: string,
  taskId: string,
  actorId: number,
  uploaderId: number,
  status: string,
  comment?: string | null,
  /** The submitted design's name, as its task page shows it. */
  designName?: string | null,
) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    const actor = await actorName(organizationId, actorId);
    const about = { organizationId, actorId, type: 'DESIGN_DECISION' as const, taskId, projectId: task.projectId };
    const word = (yours: boolean) =>
      compose.designDecision({ actor, design: designName, task: task.title, status, yours, feedback: comment });
    await notify({ ...about, recipients: [uploaderId], ...word(true) });
    if (task.assigneeId !== uploaderId) {
      await notify({ ...about, recipients: [task.assigneeId], ...word(false) });
    }
  });
}

/**
 * A subtask's approved design was copied into its parent. The copy is a draft there, so only those who may see that
 * draft are told: the original designer and the parent's assignee. No design or file is named. Each is linked to a page
 * they can open: the parent task if they may, otherwise the subtask the design came from.
 */
export function notifyDesignCopied(
  organizationId: string,
  subtaskId: string,
  parentTaskId: string,
  actorId: number,
  designerId: number,
) {
  return safely(async () => {
    const [subtask, parent] = await Promise.all([
      loadTask(organizationId, subtaskId),
      loadTask(organizationId, parentTaskId),
    ]);
    if (!subtask || !parent) return;
    const checker = accessChecker(organizationId);
    const participants = [...new Set([designerId, parent.assigneeId])].filter(
      (id): id is number => typeof id === 'number',
    );
    const onParent: number[] = [];
    const onSubtask: number[] = [];
    for (const userId of participants) {
      const access = await checker.check({ userId }, { type: 'TASK_UPDATED', taskId: parentTaskId, projectId: null });
      if (access.readable) onParent.push(userId);
      else if (userId === designerId) onSubtask.push(userId);
    }
    const actor = await actorName(organizationId, actorId);
    const about = { organizationId, actorId, type: 'TASK_UPDATED' as const, projectId: parent.projectId };
    await notify({
      ...about,
      recipients: onParent,
      ...compose.designCopiedToParent({ actor, parent: parent.title }),
      taskId: parentTaskId,
    });
    await notify({
      ...about,
      recipients: onSubtask,
      ...compose.designCopiedFromSubtask({ actor, subtask: subtask.title }),
      taskId: subtaskId,
    });
  });
}

export function notifyAddedToProject(organizationId: string, projectId: string, userId: number, actorId: number) {
  return safely(async () => {
    const project = await Project.findOne({ where: { id: projectId, organizationId }, attributes: ['name'] });
    if (!project) return;
    await notify({
      organizationId,
      recipients: [userId],
      actorId,
      type: 'ADDED_TO_PROJECT',
      ...compose.addedToProject({ actor: await actorName(organizationId, actorId), project: project.name }),
      projectId,
    });
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Reminds assignees about unfinished work in open projects: the day before its deadline, on the day, and once when it is
 * overdue, judged by the organization's own date. Completed work, work waiting for review, and work in completed,
 * archived or deleted projects gets none. A run holds an advisory lock, so runs that overlap cannot send twice.
 */
export async function sendDeadlineReminders(now: Date = new Date()): Promise<number> {
  return sequelize.transaction(async (transaction) => {
    const [lock] = await sequelize.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtext('flowtrium:deadline-reminders')) AS \"locked\"",
      { type: QueryTypes.SELECT, transaction },
    );
    if (!lock?.locked) return 0;

    // A wide net in server time; each task is then judged by its organization's own date.
    const day = (offset: number) => new Date(now.getTime() + offset * DAY_MS).toISOString().slice(0, 10);
    const tasks = await Task.findAll({
      where: {
        assigneeId: { [Op.ne]: null },
        deadline: { [Op.between]: [day(-(OVERDUE_REMINDER_DAYS + 1)), day(2)] },
      },
      attributes: ['id', 'title', 'deadline', 'assigneeId', 'organizationId', 'projectId', 'parentTaskId'],
      include: [
        { model: TaskStatus, as: 'taskStatus', attributes: ['name'], where: { isCompleted: false } },
        { model: Project, as: 'project', attributes: ['id', 'status', 'statusId', 'archivedAt'], required: true },
      ],
      transaction,
    });
    if (tasks.length === 0) return 0;

    const organizationIds = [...new Set(tasks.map((t) => t.organizationId))];
    const [organizations, already, people, closedStatuses] = await Promise.all([
      OrganizationSetting.findAll({
        where: { id: organizationIds, status: 'ACTIVE' },
        attributes: ['id', 'timezone'],
        transaction,
      }),
      Notification.findAll({
        where: { type: 'DEADLINE_REMINDER', taskId: tasks.map((t) => t.id) },
        attributes: ['taskId', 'userId', 'message', 'createdAt'],
        transaction,
      }),
      User.findAll({
        where: { id: [...new Set(tasks.map((t) => t.assigneeId as number))], status: 'ACTIVE' },
        attributes: ['id', 'organizationId'],
        transaction,
      }),
      Promise.all(organizationIds.map((id) => completedStatusIds(id, transaction))),
    ]);
    const timezoneOf = new Map(organizations.map((o) => [o.id, o.timezone]));
    const activeIn = new Set(people.map((u) => `${u.organizationId}:${u.id}`));
    const completedIds = new Set(closedStatuses.flatMap((ids) => [...ids]));
    // By stage and deadline, not wording: a reworded or renamed task is not reminded of again.
    const sent = new Set(already.map((n) => `${n.taskId}:${n.userId}:${reminderKey(n.message)}`));
    // Reminders written before they named a stage: they count for the day they were sent.
    const sentToday = new Set(
      already
        .filter((n) => !n.message && n.createdAt.getTime() > now.getTime() - DAY_MS)
        .map((n) => `${n.taskId}:${n.userId}`),
    );

    const checkers = new Map(organizationIds.map((id) => [id, accessChecker(id)]));
    const parentIds = [...new Set(tasks.map((t) => t.parentTaskId).filter((id): id is string => !!id))];
    const parents = parentIds.length
      ? await Task.findAll({ where: { id: parentIds }, attributes: ['id', 'title', 'organizationId'], transaction })
      : [];
    const parentById = new Map(parents.map((p) => [`${p.organizationId}:${p.id}`, p]));

    const rows = [];
    for (const task of tasks) {
      const timezone = timezoneOf.get(task.organizationId);
      // No entry means the organization is deactivated: its people can't sign in to see a reminder.
      if (!timezone || !activeIn.has(`${task.organizationId}:${task.assigneeId}`)) continue;
      const { taskStatus, project } = task as unknown as { taskStatus: { name: string }; project: Project };
      // Work under review is waiting for its reviewers, not for the assignee.
      if (taskStatus.name.trim().toLowerCase() === 'under review') continue;
      if (projectStateFrom(project, completedIds).lifecycle !== 'ongoing') continue;

      const stage = reminderStage(String(task.deadline), timezone, now);
      if (!stage) continue;
      const key = `${task.id}:${task.assigneeId}`;
      if (sent.has(`${key}:${reminderKeyFor(String(task.deadline), stage)}`) || sentToday.has(key)) continue;

      // The parent is named only if the assignee may open it.
      const parent = task.parentTaskId ? parentById.get(`${task.organizationId}:${task.parentTaskId}`) : undefined;
      const namesParent =
        !!parent &&
        (
          await checkers
            .get(task.organizationId)!
            .check({ userId: task.assigneeId as number }, { type: 'DEADLINE_REMINDER', taskId: parent.id, projectId: null })
        ).readable;
      const text = reminderText(task.title, String(task.deadline), stage, {
        subtask: !!task.parentTaskId,
        parent: namesParent ? parent!.title : null,
      });

      rows.push({
        organizationId: task.organizationId,
        userId: task.assigneeId as number,
        actorId: null,
        type: 'DEADLINE_REMINDER',
        title: text.title,
        message: text.message,
        taskId: task.id,
        projectId: task.projectId,
      });
    }
    // People who switched deadline reminders off are skipped.
    const muted = await mutedRecipients([...new Set(rows.map((r) => r.userId))], 'DEADLINE_REMINDER');
    const permitted = await Promise.all(
      rows.map((r) => checkers.get(r.organizationId)!.check({ userId: r.userId }, r)),
    );
    const wanted = rows.filter((r, index) => !muted.has(r.userId) && permitted[index].readable);
    if (wanted.length > 0) {
      await Notification.bulkCreate(wanted, { transaction });
    }
    return wanted.length;
  });
}

export interface TaskChange {
  /** Each significant change, with its previous and new value as shown to people. */
  changes: ValueChange[];
  outcome?: 'completed' | 'reopened';
  statusChanged?: boolean;
  /** People already told by a more specific notification, such as the new assignee. */
  except?: number[];
}

/** One notification for everything significant a single edit changed on a task or subtask. */
export function notifyTaskChanged(organizationId: string, taskId: string, actorId: number, change: TaskChange) {
  return safely(async () => {
    if (change.changes.length === 0 && !change.outcome) return;
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    const recipients: Array<number | null> = [task.assigneeId, task.assignedBy];
    if (change.outcome || change.statusChanged) recipients.push(task.project?.managerId ?? null);
    await notify({
      organizationId,
      recipients: recipients.filter((id) => !change.except?.includes(id as number)),
      actorId,
      type: change.outcome === 'reopened' ? 'TASK_REOPENED' : 'TASK_UPDATED',
      ...compose.taskChanged({
        actor: await actorName(organizationId, actorId),
        task: task.title,
        project: task.project?.name,
        subtask: !!task.parentTaskId,
        outcome: change.outcome,
        changes: change.changes,
      }),
      taskId,
      projectId: task.projectId,
    });
  });
}

export interface TaskSnapshot {
  statusId: string;
  priority: string | null;
  deadline: string | null;
}

export const snapshotOf = (task: { statusId: string; priority?: string | null; deadline?: unknown }): TaskSnapshot => ({
  statusId: task.statusId,
  priority: task.priority ?? null,
  deadline: task.deadline ? String(task.deadline).slice(0, 10) : null,
});

/**
 * Tells people what an edit changed that matters: the status, the deadline and the priority. `statusChosen` is false when
 * the status only followed an assignment, which the assignment notification already says.
 */
export function notifyTaskEdited(
  organizationId: string,
  taskId: string,
  actorId: number,
  before: TaskSnapshot,
  after: TaskSnapshot,
  options: { statusChosen: boolean; except?: number[] },
) {
  return safely(async () => {
    const changes: ValueChange[] = [];
    let outcome: TaskChange['outcome'];
    let statusChanged = false;
    if (options.statusChosen && before.statusId !== after.statusId) {
      const statuses = await TaskStatus.findAll({
        where: { id: [before.statusId, after.statusId], organizationId },
        attributes: ['id', 'name', 'isCompleted'],
      });
      const from = statuses.find((s) => s.id === before.statusId);
      const to = statuses.find((s) => s.id === after.statusId);
      if (to) {
        statusChanged = true;
        if (to.isCompleted && !from?.isCompleted) outcome = 'completed';
        else if (!to.isCompleted && from?.isCompleted) outcome = 'reopened';
        else changes.push({ field: 'status', from: from?.name ?? null, to: to.name });
      }
    }
    if (before.deadline !== after.deadline) {
      changes.push({ field: 'deadline', from: formatDay(before.deadline), to: formatDay(after.deadline) });
    }
    if (before.priority !== after.priority && after.priority) {
      changes.push({ field: 'priority', from: enumLabel(before.priority), to: enumLabel(after.priority) });
    }
    await notifyTaskChanged(organizationId, taskId, actorId, {
      changes,
      outcome,
      statusChanged,
      except: options.except,
    });
  });
}

/** Tells someone work was taken from them. The task is named and linked only if they may still open it. */
export function notifyAssignmentRemoved(
  organizationId: string,
  taskId: string,
  previousAssigneeId: number,
  actorId: number,
) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    const access = await accessChecker(organizationId).check(
      { userId: previousAssigneeId },
      { type: 'TASK_UPDATED', taskId, projectId: null },
    );
    await notify({
      organizationId,
      recipients: [previousAssigneeId],
      actorId,
      type: 'TASK_UPDATED',
      ...(access.readable
        ? {
            ...compose.assignmentRemoved({
              actor: await actorName(organizationId, actorId),
              task: task.title,
              project: task.project?.name,
              subtask: !!task.parentTaskId,
            }),
            taskId,
            projectId: task.projectId,
          }
        : safeNotice('assignmentRemoved')),
    });
  });
}

/** Tells someone they were removed from a project, naming it only if they still take part in it some other way. */
export function notifyRemovedFromProject(organizationId: string, projectId: string, userId: number, actorId: number) {
  return safely(async () => {
    const project = await Project.findOne({ where: { id: projectId, organizationId }, attributes: ['name'] });
    if (!project) return;
    const access = await accessChecker(organizationId).check(
      { userId },
      { type: 'PROJECT_UPDATED', taskId: null, projectId },
    );
    await notify({
      organizationId,
      recipients: [userId],
      actorId,
      type: 'PROJECT_UPDATED',
      ...(access.readable
        ? {
            ...compose.removedFromProject({
              actor: await actorName(organizationId, actorId),
              project: project.name,
            }),
            projectId,
          }
        : safeNotice('projectRemoved')),
    });
  });
}

/** Sends one notice about a project. Who may be told, and whether it links, follows the shared access rule. */
async function notifyAboutProject(
  organizationId: string,
  projectId: string,
  recipients: Array<number | null | undefined>,
  notice: { actorId: number; type: 'PROJECT_UPDATED' | 'ADDED_TO_PROJECT' | 'TASK_UPDATED' } & Notice,
) {
  await notify({ organizationId, recipients, projectId, ...notice });
}

export interface DeletedTasks {
  title: string;
  isSubtask: boolean;
  projectId: string;
  projectName: string | null;
  /** Assignees and assigners of the task and its subtasks, read before they were deleted. */
  people: Array<number | null>;
}

/** What a deletion notice needs, read while the task still exists. */
export async function deletionFacts(organizationId: string, taskId: string): Promise<DeletedTasks | null> {
  const task = await Task.findOne({
    where: { id: taskId, organizationId },
    attributes: ['id', 'title', 'projectId', 'parentTaskId', 'assigneeId', 'assignedBy'],
  });
  if (!task) return null;
  const [subtasks, project] = await Promise.all([
    Task.findAll({ where: { organizationId, parentTaskId: taskId }, attributes: ['assigneeId', 'assignedBy'] }),
    Project.findOne({ where: { id: task.projectId, organizationId }, attributes: ['managerId', 'name'] }),
  ]);
  return {
    title: task.title,
    isSubtask: !!task.parentTaskId,
    projectId: task.projectId,
    projectName: project?.name ?? null,
    people: [
      ...[task, ...subtasks].flatMap((t) => [t.assigneeId, t.assignedBy]),
      project?.managerId ?? null,
    ],
  };
}

export function notifyTaskDeleted(organizationId: string, actorId: number, deleted: DeletedTasks | null) {
  return safely(async () => {
    if (!deleted) return;
    const people = [...new Set(deleted.people)].filter((id): id is number => typeof id === 'number');
    const checker = accessChecker(organizationId);
    const access = await Promise.all(
      people.map((userId) =>
        checker.check({ userId }, { type: 'TASK_UPDATED', taskId: null, projectId: deleted.projectId }),
      ),
    );
    const wording = compose.taskDeleted({
      actor: await actorName(organizationId, actorId),
      task: deleted.title,
      project: deleted.projectName,
      subtask: deleted.isSubtask,
    });
    // The task is named only to those who may be told about its project; the rest learn that something went.
    await notifyAboutProject(
      organizationId,
      deleted.projectId,
      people.filter((_, index) => access[index].readable),
      {
        actorId,
        type: 'TASK_UPDATED',
        ...wording,
      },
    );
    await notify({
      organizationId,
      recipients: people.filter((_, index) => !access[index].readable),
      actorId,
      type: 'TASK_UPDATED',
      ...safeNotice(deleted.isSubtask ? 'subtaskDeleted' : 'taskDeleted'),
    });
  });
}

export function notifyProjectCreated(organizationId: string, projectId: string, actorId: number) {
  return safely(async () => {
    const project = await Project.findOne({
      where: { id: projectId, organizationId },
      attributes: ['name', 'managerId'],
    });
    if (!project) return;
    await notifyAboutProject(organizationId, projectId, [project.managerId], {
      actorId,
      type: 'ADDED_TO_PROJECT',
      ...compose.projectCreated({ actor: await actorName(organizationId, actorId), project: project.name }),
    });
  });
}

export type ProjectEvent = 'completed' | 'reopened' | 'archived' | 'restored';

export interface ProjectChange {
  event?: ProjectEvent | null;
  /** Status, deadline and priority changes, with previous and new values. */
  changes: ValueChange[];
  /** Everyday names of other fields that changed. */
  otherFields: string[];
  /** Set when the project was handed to someone else. */
  previousManagerId?: number | null;
}

/**
 * Tells the project's team that the project changed: one notification each. A change of manager is told to the two people
 * it concerns in their own words. Completion, reopening, archiving and restoring also reach the Owners.
 */
export function notifyProjectChanged(
  organizationId: string,
  projectId: string,
  actorId: number,
  change: ProjectChange,
) {
  return safely(async () => {
    const project = await Project.findOne({
      where: { id: projectId, organizationId },
      attributes: ['name', 'managerId'],
    });
    if (!project) return;
    const reassigned = change.previousManagerId !== undefined && change.previousManagerId !== project.managerId;
    const told: number[] = [];
    const actor = await actorName(organizationId, actorId);
    if (reassigned) {
      await notifyAboutProject(organizationId, projectId, [project.managerId], {
        actorId,
        type: 'PROJECT_UPDATED',
        ...compose.managerAssigned({ actor, project: project.name }),
      });
      if (change.previousManagerId) {
        // Replacing them may have ended their access, and then the project is not named.
        const access = await accessChecker(organizationId).check(
          { userId: change.previousManagerId },
          { type: 'PROJECT_UPDATED', taskId: null, projectId },
        );
        await notify({
          organizationId,
          recipients: [change.previousManagerId],
          actorId,
          type: 'PROJECT_UPDATED',
          ...(access.readable
            ? { ...compose.managerReplaced({ actor, project: project.name }), projectId }
            : safeNotice('managerReplaced')),
        });
      }
      told.push(project.managerId, ...(change.previousManagerId ? [change.previousManagerId] : []));
    }
    if (!change.event && change.changes.length === 0 && change.otherFields.length === 0) return;
    const audience = [
      ...(await projectTeamIds(organizationId, projectId)),
      ...(change.event ? await organizationOwnerIds(organizationId) : []),
    ];
    await notifyAboutProject(
      organizationId,
      projectId,
      audience.filter((id) => !told.includes(id)),
      {
        actorId,
        type: 'PROJECT_UPDATED',
        ...compose.projectChanged({
          actor,
          project: project.name,
          event: change.event,
          changes: change.changes,
          otherFields: change.otherFields,
        }),
      },
    );
  });
}

export interface DeletedProject {
  team: number[];
}

/** Read before the project is deleted: afterwards its team can no longer be worked out. */
export async function deletedProjectFacts(organizationId: string, projectId: string): Promise<DeletedProject | null> {
  const project = await Project.findOne({ where: { id: projectId, organizationId }, attributes: ['id'] });
  if (!project) return null;
  return { team: await projectTeamIds(organizationId, projectId) };
}

export function notifyProjectDeleted(organizationId: string, actorId: number, deleted: DeletedProject | null) {
  return safely(async () => {
    if (!deleted) return;
    // No link and no name: nothing is left to open, so access to it can never be checked again.
    await notify({
      organizationId,
      recipients: deleted.team,
      actorId,
      type: 'PROJECT_UPDATED',
      ...safeNotice('projectDeleted'),
    });
  });
}

/** A file added to a task reaches its assignee and the project's manager; one added to a project reaches the project's team. */
export function notifyFileShared(
  organizationId: string,
  actorId: number,
  fileName: string,
  where: { taskId: string } | { projectId: string },
) {
  return safely(async () => {
    const actor = await actorName(organizationId, actorId);
    if ('taskId' in where) {
      const task = await loadTask(organizationId, where.taskId);
      if (!task) return;
      await notify({
        organizationId,
        recipients: [task.assigneeId, task.assignedBy, task.project?.managerId],
        actorId,
        type: 'FILE_SHARED',
        ...compose.fileOnTask({ actor, file: fileName, task: task.title, project: task.project?.name }),
        taskId: where.taskId,
        projectId: task.projectId,
      });
      return;
    }
    const project = await Project.findOne({ where: { id: where.projectId, organizationId }, attributes: ['name'] });
    if (!project) return;
    await notify({
      organizationId,
      recipients: await projectTeamIds(organizationId, where.projectId),
      actorId,
      type: 'FILE_SHARED',
      ...compose.fileOnProject({ actor, file: fileName, project: project.name }),
      projectId: where.projectId,
    });
  });
}
