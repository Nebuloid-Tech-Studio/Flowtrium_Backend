import { Op } from 'sequelize';
import { Task } from '../models/task.model';
import { Project } from '../models/project.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { TaskStatus } from '../models/task-status.model';
import { Notification } from '../models/notification.model';
import { OrganizationSetting } from '../models/organization.model';
import { ProjectMember } from '../models/project-member.model';
import { notify, mutedRecipients } from './notification.service';
import { coManagerUserIds } from './project-co-manager.service';

async function loadTask(organizationId: string, taskId: string) {
  const task = await Task.findOne({
    where: { id: taskId, organizationId },
    attributes: ['id', 'title', 'assigneeId', 'assignedBy', 'projectId'],
    include: [{ model: Project, as: 'project', attributes: ['id', 'name', 'managerId'] }],
  });
  return task ? (task.toJSON() as any) : null;
}

async function ownerIds(organizationId: string): Promise<number[]> {
  const owners = await User.findAll({
    where: { organizationId, status: 'ACTIVE' },
    attributes: ['id'],
    include: [{ model: Role, attributes: [], where: { name: 'Owner', isSystem: true } }],
  });
  return owners.map((u) => u.id);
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

/** Tells the people who can approve: the task's assigner, the project's manager, and the organization's Owners. */
export function notifyReviewRequested(organizationId: string, taskId: string, actorId: number) {
  return safely(async () => {
    const task = await loadTask(organizationId, taskId);
    if (!task) return;
    await notify({
      organizationId,
      recipients: [
        task.assignedBy,
        task.project?.managerId,
        ...(await ownerIds(organizationId)),
        ...(await coManagerUserIds(organizationId, task.projectId)),
      ],
      actorId,
      type: 'REVIEW_REQUESTED',
      title: `"${task.title}" is waiting for your review`,
      message: task.project?.name ? `Project: ${task.project.name}` : null,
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
      recipients: [task.assigneeId, task.assignedBy],
      actorId,
      type: wording.type,
      title: wording.title,
      message: reason ?? null,
      taskId,
      projectId: task.projectId,
    });
  });
}

/** Everyone who can open the task: the Owners, the project's manager and members, and the assignee. */
export async function taskAudience(organizationId: string, taskId: string): Promise<{ id: number; name: string }[]> {
  const task = await loadTask(organizationId, taskId);
  if (!task) return [];
  const members = await ProjectMember.findAll({ where: { projectId: task.projectId, organizationId }, attributes: ['userId'] });
  const ids = new Set<number>([
    ...(await ownerIds(organizationId)),
    ...members.map((m) => m.userId),
    ...[task.project?.managerId, task.assigneeId, task.assignedBy].filter((id): id is number => typeof id === 'number'),
  ]);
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

/** People @mentioned get a "mentioned you" notice; the assignee and manager get "new comment" otherwise. */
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
    await notify({
      organizationId,
      recipients: [task.assigneeId, task.project?.managerId].filter((id) => !mentioned.includes(id as number)),
      actorId,
      type: 'COMMENT_ADDED',
      title: `New comment on "${task.title}"`,
      message: comment.slice(0, 300),
      taskId,
      projectId: task.projectId,
    });
  });
}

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
    await notify({
      organizationId,
      recipients: [uploaderId],
      actorId,
      type: 'DESIGN_DECISION',
      title: `Your design on "${task.title}" ${outcome}`,
      message: comment ?? null,
      taskId,
      projectId: task.projectId,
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
// An overdue task is chased for a week; after that the reminders stop repeating themselves.
const OVERDUE_REMINDER_DAYS = 7;

/** The calendar date in a timezone, as YYYY-MM-DD (the shape a deadline is stored in). */
function dateIn(timezone: string, offsetDays = 0): string {
  const at = new Date(Date.now() + offsetDays * DAY_MS);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/**
 * Reminds assignees about unfinished tasks that are due tomorrow or today, or up to a week
 * overdue, judged by the organization's own date. Each person is reminded about each task
 * at most once a day.
 */
export async function sendDeadlineReminders(): Promise<number> {
  // A wide net in server time; each task is then judged by its organization's own date.
  const tasks = await Task.findAll({
    where: {
      assigneeId: { [Op.ne]: null },
      deadline: {
        [Op.between]: [
          new Date(Date.now() - (OVERDUE_REMINDER_DAYS + 1) * DAY_MS).toISOString().slice(0, 10),
          new Date(Date.now() + 2 * DAY_MS).toISOString().slice(0, 10),
        ],
      },
    },
    attributes: ['id', 'title', 'deadline', 'assigneeId', 'organizationId', 'projectId'],
    include: [
      { model: TaskStatus, as: 'taskStatus', attributes: [], where: { isCompleted: false } },
      { model: Project, as: 'project', attributes: [], required: true },
    ],
  });
  if (tasks.length === 0) return 0;

  const [organizations, already] = await Promise.all([
    OrganizationSetting.findAll({
      where: { id: [...new Set(tasks.map((t) => t.organizationId))], status: 'ACTIVE' },
      attributes: ['id', 'timezone'],
    }),
    Notification.findAll({
      where: {
        type: 'DEADLINE_REMINDER',
        taskId: tasks.map((t) => t.id),
        createdAt: { [Op.gte]: new Date(Date.now() - DAY_MS) },
      },
      attributes: ['taskId', 'userId'],
    }),
  ]);
  const timezoneOf = new Map(organizations.map((o) => [o.id, o.timezone]));
  const reminded = new Set(already.map((n) => `${n.taskId}:${n.userId}`));

  const rows = [];
  for (const task of tasks) {
    const timezone = timezoneOf.get(task.organizationId);
    // No entry means the organization is deactivated: its people can't sign in to see a reminder.
    if (!timezone || reminded.has(`${task.id}:${task.assigneeId}`)) continue;

    const due = String(task.deadline).slice(0, 10);
    const today = dateIn(timezone);
    if (due > dateIn(timezone, 1) || due < dateIn(timezone, -OVERDUE_REMINDER_DAYS)) continue;

    const when = due < today ? `was due on ${due}` : due === today ? 'is due today' : 'is due tomorrow';
    rows.push({
      organizationId: task.organizationId,
      userId: task.assigneeId as number,
      actorId: null,
      type: 'DEADLINE_REMINDER',
      title: `"${task.title}" ${when}`.slice(0, 255),
      taskId: task.id,
      projectId: task.projectId,
    });
  }
  // People who switched deadline reminders off are skipped.
  const muted = await mutedRecipients([...new Set(rows.map((r) => r.userId))], 'DEADLINE_REMINDER');
  const wanted = rows.filter((r) => !muted.has(r.userId));
  if (wanted.length > 0) {
    await Notification.bulkCreate(wanted);
  }
  return wanted.length;
}

/** The people working on a project: its manager and its members. */
async function projectTeam(organizationId: string, projectId: string) {
  const project = await Project.findOne({ where: { id: projectId, organizationId }, attributes: ['id', 'name', 'managerId'] });
  if (!project) return null;
  const members = await ProjectMember.findAll({ where: { projectId, organizationId }, attributes: ['userId'] });
  return { project, ids: [project.managerId, ...members.map((m) => m.userId)] };
}

/** Tells the project's team that the project changed. `change` reads as a sentence, e.g. "Status changed to On Hold". */
export function notifyProjectUpdated(
  organizationId: string,
  projectId: string,
  actorId: number,
  change: string,
  alsoNotify: (number | null | undefined)[] = [],
) {
  return safely(async () => {
    const team = await projectTeam(organizationId, projectId);
    if (!team) return;
    await notify({
      organizationId,
      recipients: [...team.ids, ...alsoNotify],
      actorId,
      type: 'PROJECT_UPDATED',
      title: `The project "${team.project.name}" was updated`,
      message: change,
      projectId,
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
        recipients: [task.assigneeId, task.project?.managerId],
        actorId,
        type: 'FILE_SHARED',
        title: `${who} shared "${fileName}" on "${task.title}"`,
        message: task.project?.name ? `Project: ${task.project.name}` : null,
        taskId: where.taskId,
        projectId: task.projectId,
      });
      return;
    }
    const team = await projectTeam(organizationId, where.projectId);
    if (!team) return;
    await notify({
      organizationId,
      recipients: team.ids,
      actorId,
      type: 'FILE_SHARED',
      title: `${who} shared "${fileName}" in the project "${team.project.name}"`,
      projectId: where.projectId,
    });
  });
}
