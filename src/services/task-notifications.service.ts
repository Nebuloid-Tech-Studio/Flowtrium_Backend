import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { TaskComment } from '../models/task-comment.model';
import { completedStatusIds, projectStateFrom } from './project-state';
import { OVERDUE_REMINDER_DAYS, reminderStage, reminderText } from './deadline-reminder-rules';
import {
  organizationOwnerIds,
  projectTeamIds,
  reviewerIds,
  taskViewerIds,
} from './notification-audience';
import { accessChecker } from './notification-access';
import { SAFE_NOTICES } from './notification-redaction';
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

export function notifyTaskAssigned(organizationId: string, taskId: string, assigneeId: number, actorId: number) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    await notify({
      organizationId,
      recipients: [assigneeId],
      actorId,
      type: 'TASK_ASSIGNED',
      title: `You were assigned "${task.title}"`,
      message: task.project?.name ? `Project: ${task.project.name}` : null,
      taskId,
      projectId: task.projectId,
    });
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
    const parent = await Task.findOne({
      where: { id: subtask.parentTaskId, organizationId },
      attributes: ['id', 'title'],
    });
    const projectName = (subtask as unknown as { project?: { name?: string } }).project?.name;
    const message = [parent?.title ? `Task: ${parent.title}` : null, projectName ? `Project: ${projectName}` : null]
      .filter(Boolean)
      .join(' · ');
    await notify({
      organizationId,
      recipients: [assigneeId],
      actorId,
      type: 'TASK_ASSIGNED',
      title: `You were assigned subtask "${subtask.title}"`,
      message: message || null,
      taskId: subtask.id,
      projectId: subtask.projectId,
    });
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
    const designs = round.designs ?? 0;
    const message = [
      task.project?.name ? `Project: ${task.project.name}` : null,
      designs > 0 ? `${designs} design${designs === 1 ? '' : 's'} submitted` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    await notify({
      organizationId,
      recipients: await reviewerIds(organizationId, task, round.finalStage ? 'owner' : 'manager'),
      actorId,
      type: 'REVIEW_REQUESTED',
      title: round.finalStage
        ? `"${task.title}" is waiting for your final approval`
        : round.resubmitted
          ? `"${task.title}" was resubmitted for your review`
          : `"${task.title}" is waiting for your review`,
      message: message || null,
      taskId,
      projectId: task.projectId,
    });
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
    const wording = {
      APPROVED: { type: 'TASK_APPROVED' as const, title: `"${task.title}" was approved` },
      REJECTED: { type: 'TASK_REJECTED' as const, title: `"${task.title}" needs changes` },
      REOPENED: { type: 'TASK_REOPENED' as const, title: `"${task.title}" was reopened` },
    }[decision];
    await notify({
      organizationId,
      // A revision is the assignee's to act on; completion and reopening also concern the project's manager.
      recipients: [task.assigneeId, task.assignedBy, ...(decision === 'REJECTED' ? [] : [task.project?.managerId])],
      actorId,
      type: wording.type,
      title: wording.title,
      message: reason ?? null,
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
    if (mentioned.length > 0) {
      const actor = await User.findByPk(actorId, { attributes: ['name'] });
      await notify({
        organizationId,
        recipients: mentioned,
        actorId,
        type: 'MENTION',
        title: `${actor?.name ?? 'Someone'} mentioned you on "${task.title}"`,
        message: comment.slice(0, 300),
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
      title: `New comment on "${task.title}"`,
      message: comment.slice(0, 300),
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
      title: `New comment on a design in "${task.title}"`,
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
) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    const outcome =
      status === 'APPROVED' ? 'was approved' : status === 'REJECTED' ? 'was rejected' : 'needs changes';
    const about = { organizationId, actorId, type: 'DESIGN_DECISION' as const, message: comment ?? null, taskId, projectId: task.projectId };
    await notify({ ...about, recipients: [uploaderId], title: `Your design on "${task.title}" ${outcome}` });
    if (task.assigneeId !== uploaderId) {
      await notify({ ...about, recipients: [task.assigneeId], title: `A design on "${task.title}" ${outcome}` });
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
    const about = { organizationId, actorId, type: 'TASK_UPDATED' as const, projectId: parent.projectId };
    await notify({
      ...about,
      recipients: onParent,
      title: `A subtask design was copied into "${parent.title}"`,
      taskId: parentTaskId,
    });
    await notify({
      ...about,
      recipients: onSubtask,
      title: `Your design on "${subtask.title}" was copied into its parent task`,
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
      title: `You were added to the project "${project.name}"`,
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
      attributes: ['id', 'title', 'deadline', 'assigneeId', 'organizationId', 'projectId'],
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
    const sent = new Set(already.map((n) => `${n.taskId}:${n.userId}:${n.message}`));
    // Reminders written before they named a stage: they count for the day they were sent.
    const sentToday = new Set(
      already
        .filter((n) => !n.message && n.createdAt.getTime() > now.getTime() - DAY_MS)
        .map((n) => `${n.taskId}:${n.userId}`),
    );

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
      const text = reminderText(task.title, String(task.deadline), stage);
      const key = `${task.id}:${task.assigneeId}`;
      if (sent.has(`${key}:${text.message}`) || sentToday.has(key)) continue;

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
    const checkers = new Map(organizationIds.map((id) => [id, accessChecker(id)]));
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
  /** One phrase per significant change, e.g. "Deadline: 2030-01-01". */
  changes: string[];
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
      title:
        change.outcome === 'completed'
          ? `"${task.title}" was completed`
          : change.outcome === 'reopened'
            ? `"${task.title}" was reopened`
            : `"${task.title}" was updated`,
      message: change.changes.join('. ') || null,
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

const titleCase = (value: string) => value.charAt(0) + value.slice(1).toLowerCase();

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
    const changes: string[] = [];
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
        else changes.push(`Status: ${to.name}`);
      }
    }
    if (before.deadline !== after.deadline) {
      changes.push(after.deadline ? `Deadline: ${after.deadline}` : 'Deadline removed');
    }
    if (before.priority !== after.priority && after.priority) {
      changes.push(`Priority: ${titleCase(after.priority)}`);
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
        ? { title: `You are no longer assigned to "${task.title}"`, taskId, projectId: task.projectId }
        : { title: SAFE_NOTICES.assignmentRemoved }),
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
        ? { title: `You were removed from the project "${project.name}"`, projectId }
        : { title: SAFE_NOTICES.projectRemoved }),
    });
  });
}

/** Sends one notice about a project. Who may be told, and whether it links, follows the shared access rule. */
async function notifyAboutProject(
  organizationId: string,
  projectId: string,
  recipients: Array<number | null | undefined>,
  notice: { actorId: number; type: 'PROJECT_UPDATED' | 'ADDED_TO_PROJECT' | 'TASK_UPDATED'; title: string; message?: string | null },
) {
  await notify({ organizationId, recipients, projectId, ...notice });
}

export interface DeletedTasks {
  title: string;
  isSubtask: boolean;
  projectId: string;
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
    Project.findOne({ where: { id: task.projectId, organizationId }, attributes: ['managerId'] }),
  ]);
  return {
    title: task.title,
    isSubtask: !!task.parentTaskId,
    projectId: task.projectId,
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
    // The task is named only to those who may be told about its project; the rest learn that something went.
    await notifyAboutProject(
      organizationId,
      deleted.projectId,
      people.filter((_, index) => access[index].readable),
      {
        actorId,
        type: 'TASK_UPDATED',
        title: `The ${deleted.isSubtask ? 'subtask' : 'task'} "${deleted.title}" was deleted`,
      },
    );
    await notify({
      organizationId,
      recipients: people.filter((_, index) => !access[index].readable),
      actorId,
      type: 'TASK_UPDATED',
      title: deleted.isSubtask ? SAFE_NOTICES.subtaskDeleted : SAFE_NOTICES.taskDeleted,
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
      title: `You are the manager of the new project "${project.name}"`,
    });
  });
}

export type ProjectEvent = 'completed' | 'reopened' | 'archived' | 'restored';

export interface ProjectChange {
  event?: ProjectEvent | null;
  /** One sentence per significant change. */
  changes: string[];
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
    if (reassigned) {
      await notifyAboutProject(organizationId, projectId, [project.managerId], {
        actorId,
        type: 'PROJECT_UPDATED',
        title: `You are now the manager of the project "${project.name}"`,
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
            ? { title: `You are no longer the manager of the project "${project.name}"`, projectId }
            : { title: SAFE_NOTICES.managerReplaced }),
        });
      }
      told.push(project.managerId, ...(change.previousManagerId ? [change.previousManagerId] : []));
    }
    if (!change.event && change.changes.length === 0) return;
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
        title: `The project "${project.name}" was ${change.event ?? 'updated'}`,
        message: change.changes.join('. ') || null,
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
      title: SAFE_NOTICES.projectDeleted,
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
    const actor = await User.findByPk(actorId, { attributes: ['name'] });
    const who = actor?.name ?? 'Someone';
    if ('taskId' in where) {
      const task = await loadTask(organizationId, where.taskId);
      if (!task) return;
      await notify({
        organizationId,
        recipients: [task.assigneeId, task.assignedBy, task.project?.managerId],
        actorId,
        type: 'FILE_SHARED',
        title: `${who} shared "${fileName}" on "${task.title}"`,
        message: task.project?.name ? `Project: ${task.project.name}` : null,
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
      title: `${who} shared "${fileName}" in the project "${project.name}"`,
      projectId: where.projectId,
    });
  });
}
