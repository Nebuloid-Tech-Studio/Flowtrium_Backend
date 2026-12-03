import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { addAssigneeToTeam } from './project-member.service';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { User } from '../models/user.model';
import { Role as RoleModel } from '../models/role.model';
import { Department } from '../models/department.model';
import { Role, TaskActivityAction, TaskPriority, TaskType } from '../types';
import { destroyTasksWithDependents, removeStoredFiles } from './task-deletion.service';
import { TaskAuthorizationService } from './task-authorization.service';
import { TaskMember } from '../models/task-member.model';
import {
  notifySubtaskAssigned,
  deletionFacts,
  notifyAssignmentRemoved,
  notifyTaskDeleted,
  notifyTaskEdited,
  snapshotOf,
} from './task-notifications.service';
import { subtaskAssignmentChange } from './subtask-assignment-change';
import { subtaskStatusEditAllowed } from './subtask-review-status';
import * as taskReviewService from './task-review.service';
import { canAssignTo, getAssignableUsers } from './user.service';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { effectiveSubtaskProgress } from './task-progress.service';
import {
  assignerAfter,
  createActivityLog,
  ensureTaskMember,
  getCompletedStatus,
  resolveTaskStatus,
} from './task-activity.service';
import { STATUS_REVIEW_BLOCKED, startWorkRefusal } from './task-status-rules';
import { assertCompletionAllowed, assertStatusChangeAllowed, lockTaskForStatus } from './task-status-guard.service';
import { tasksNeedingRevision } from './task-revision-state';
import { assertSubtaskWithinParent, lockProjectForDeadlines, sameDay } from './subtask-deadline-rules';
import { lockOpenProject } from './project-lock';
import { mayOpenSubtask, onlyOpenSubtasks, subtaskScope } from './task-visibility';

const taskAuthorization = new TaskAuthorizationService();

const SUBTASK_STATUS_ATTRS = ['id', 'name', 'color', 'isCompleted', 'sortOrder', 'isDefault'];
const SUBTASK_ASSIGNEE_ATTRS = [
  'id',
  'name',
  'email',
  'avatar',
  'departmentId',
  'status',
];

export interface SubtaskListRow {
  id: string;
  taskId: string;
  title: string;
  completed: boolean;
  sortOrder: number;
  assignee: Record<string, unknown> | null;
  status: Record<string, unknown> | null;
  progress: number;
  deadline: string | null;
  /** The review returned it and the revision is not resubmitted yet. */
  needsRevision: boolean;
}

function toSubtaskListRow(task: Task, needsRevision = false): SubtaskListRow {
  const t = task.toJSON() as any;
  return {
    id: t.id,
    taskId: t.parentTaskId,
    title: t.title,
    completed: t.taskStatus?.isCompleted === true,
    sortOrder: t.sortOrder ?? 0,
    assignee: t.assignee || null,
    status: t.taskStatus || null,
    progress: effectiveSubtaskProgress(
      Number(t.progress) || 0,
      t.taskStatus?.isCompleted === true,
    ),
    deadline: t.deadline,
    needsRevision,
  };
}

async function findSubtask(
  taskId: string,
  subtaskId: string,
  organizationId: string,
): Promise<Task> {
  const record = await Task.findOne({
    where: {
      id: subtaskId,
      parentTaskId: taskId,
      organizationId,
      taskType: TaskType.SUBTASK,
    },
    include: [{ model: TaskStatus, as: 'taskStatus', attributes: SUBTASK_STATUS_ATTRS }],
  });
  if (!record) {
    throw new Error('Subtask not found');
  }
  return record;
}

/** Owner > Manager > Employee > Freelancer. Admins rank with Owners. */
function rankOf(roleName: string): number {
  const name = roleName.trim().toLowerCase();
  if (name === 'owner' || name === 'admin' || name === 'superadmin') return 4;
  if (name === 'manager') return 3;
  if (name === 'employee') return 2;
  return 1;
}

/** Active people in the organization whose rank is at or below `actorRank`, other than the actor. */
async function orgPeopleAtOrBelowRank(
  organizationId: string,
  actorId: number,
  actorRank: number,
): Promise<number[]> {
  const people = await User.findAll({
    where: { organizationId, status: 'ACTIVE', id: { [Op.ne]: actorId } },
    attributes: ['id', 'roleId'],
  });
  const roles = await RoleModel.findAll({
    where: { id: [...new Set(people.map((p) => p.roleId))] },
    attributes: ['id', 'name'],
  });
  const roleNameById = new Map(roles.map((r) => [r.id, r.name]));
  return people
    .filter((p) => rankOf(roleNameById.get(p.roleId) ?? '') <= actorRank)
    .map((p) => p.id);
}

/**
 * People the actor may give a subtask to, never the actor themselves. Managers may give to any
 * employee in the organization, employees to any employee or freelancer in it. Everyone else only
 * to project people at their own rank or below.
 */
async function subtaskPeopleIds(
  organizationId: string,
  projectId: string,
  actorId: number,
  actorRole: string,
): Promise<number[]> {
  const role = actorRole.toUpperCase();
  if (role === Role.MANAGER) {
    const users = await getAssignableUsers(organizationId, actorId, Role.MANAGER);
    return users.filter((u) => u.id !== actorId).map((u) => u.id);
  }
  if (role === Role.EMPLOYEE) {
    return orgPeopleAtOrBelowRank(organizationId, actorId, rankOf(role));
  }
  const [project, members] = await Promise.all([
    Project.findOne({ where: { id: projectId, organizationId }, attributes: ['managerId'] }),
    ProjectMember.findAll({ where: { projectId, organizationId }, attributes: ['userId'] }),
  ]);
  const ids = [...new Set([...(project ? [project.managerId] : []), ...members.map((m) => m.userId)])]
    .filter((id) => id !== actorId);
  if (ids.length === 0) return [];

  const people = await User.findAll({
    where: { id: ids, organizationId, status: 'ACTIVE' },
    attributes: ['id', 'roleId'],
  });
  const roles = await RoleModel.findAll({
    where: { id: [...new Set(people.map((p) => p.roleId))] },
    attributes: ['id', 'name'],
  });
  const roleNameById = new Map(roles.map((r) => [r.id, r.name]));
  const actorRank = rankOf(actorRole);
  return people
    .filter((p) => rankOf(roleNameById.get(p.roleId) ?? '') <= actorRank)
    .map((p) => p.id);
}

/**
 * Who a subtask may go to. Whoever manages the task uses the normal assignment rule; the task's
 * assignee may give subtasks to people on the same project at their own rank or below.
 */
export async function assertAssigneeEligible(
  organizationId: string,
  assigneeId: number,
  actorId: number,
  actorRole: Role,
  scope?: { managesTask: boolean; projectId: string },
): Promise<void> {
  const assignee = await User.findOne({
    where: { id: assigneeId, organizationId, status: 'ACTIVE' },
  });
  if (!assignee) {
    throw new Error('Assignee not found in your organization');
  }
  if (scope && !scope.managesTask) {
    const people = await subtaskPeopleIds(organizationId, scope.projectId, actorId, actorRole);
    if (people.includes(assigneeId)) return;
    throw new Error('Assignee not found in your organization');
  }
  if (!(await canAssignTo(organizationId, actorId, actorRole, assigneeId))) {
    throw new Error('Assignee not found in your organization');
  }
}

/** People the current person may give a subtask of this task to. */
export async function listSubtaskAssignees(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
): Promise<Array<{ id: number; name: string }>> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });
  if (!taskAuthorization.canAddSubtasks(ctx) && !taskAuthorization.canUpdateSubtask(ctx)) {
    throw new Error('Forbidden');
  }
  if (taskAuthorization.canManageSubtasks(ctx)) {
    const users = await getAssignableUsers(organizationId, userId, userRole);
    return users.map((u) => ({ id: u.id, name: u.name }));
  }
  const ids = await subtaskPeopleIds(organizationId, ctx.task!.projectId, userId, userRole);
  if (ids.length === 0) return [];
  const users = await User.findAll({
    where: { id: ids, organizationId, status: 'ACTIVE' },
    attributes: ['id', 'name'],
    order: [['name', 'ASC']],
  });
  return users.map((u) => ({ id: u.id, name: u.name }));
}

/** A subtask enters review only by being submitted, which is also what publishes its designs. */
async function assertNotReviewStatus(organizationId: string, statusId: string): Promise<void> {
  const status = await TaskStatus.findOne({ where: { id: statusId, organizationId } });
  const name = status?.name?.trim().toLowerCase();
  if (name === 'under review' || name === 'revision required') {
    throw new Error(STATUS_REVIEW_BLOCKED);
  }
}

async function validateStatus(organizationId: string, statusId?: string): Promise<string> {
  if (statusId === undefined) {
    return resolveTaskStatus(organizationId);
  }
  const status = await TaskStatus.findOne({
    where: { id: statusId, organizationId },
  });
  if (!status) {
    throw new Error('Task status not found in your organization');
  }
  return statusId;
}

export async function listSubtasks(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canViewTask(ctx)) {
    throw new Error('Forbidden');
  }

  // Opening the parent does not open every subtask of it.
  const rows = await Task.findAll({
    where: onlyOpenSubtasks(
      { parentTaskId: taskId, organizationId, taskType: TaskType.SUBTASK },
      await subtaskScope(userRole, userId, organizationId),
    ),
    include: [
      { model: TaskStatus, as: 'taskStatus', attributes: SUBTASK_STATUS_ATTRS },
      { model: User, as: 'assignee', attributes: SUBTASK_ASSIGNEE_ATTRS },
    ],
    order: [
      ['sortOrder', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  });

  const revisions = await tasksNeedingRevision(
    organizationId,
    rows.map((row) => ({ id: row.id, statusName: (row.toJSON() as any).taskStatus?.name })),
  );
  return rows.map((row) => toSubtaskListRow(row, revisions.has(row.id)));
}

export async function createSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  data: {
    title: string;
    description?: string;
    priority?: TaskPriority;
    deadline?: string | null;
    assigneeId?: number | null;
    statusId?: string;
    estimatedHours?: number | null;
    sortOrder?: number;
  },
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  // Whoever manages the task, or the person it is assigned to, may split it into subtasks. That is decided as if the
  // project were open, so a closed project is explained only to someone who could otherwise add the subtask.
  const rights = { ...ctx, projectCompleted: false, projectArchived: false };
  if (!taskAuthorization.canCreateTask(rights) && !taskAuthorization.canAddSubtasks(rights)) {
    throw new Error('Forbidden');
  }
  taskAuthorization.assertProjectTakesNewTasks(ctx);

  const parent = ctx.task!;
  if (parent.taskType === TaskType.SUBTASK) {
    throw new Error('Subtasks cannot contain subtasks');
  }

  if (data.assigneeId) {
    await assertAssigneeEligible(organizationId, data.assigneeId, userId, userRole, {
      managesTask: taskAuthorization.canManageSubtasks(ctx),
      projectId: parent.projectId,
    });
  }

  const statusId = await validateStatus(organizationId, data.statusId);
  if (data.statusId !== undefined) {
    await assertNotReviewStatus(organizationId, statusId);
  }

  const created = await sequelize.transaction(async (tx: Transaction) => {
    await lockOpenProject(organizationId, parent.projectId, tx, { newTask: true });
    // A subtask's due date may not pass its parent's. Checked against the parent as it is locked now.
    await assertSubtaskWithinParent(organizationId, taskId, data.deadline ?? null, tx);
    let sortOrder = data.sortOrder;
    if (sortOrder === undefined) {
      const max = (await Task.max('sortOrder', {
        where: { parentTaskId: taskId },
      })) as number | null;
      sortOrder = (max ?? -1) + 1;
    }

    const record = await Task.create(
      {
        organizationId,
        projectId: parent.projectId,
        departmentId: parent.departmentId,
        parentTaskId: taskId,
        taskType: TaskType.SUBTASK,
        title: data.title,
        description: data.description ?? null,
        priority: data.priority ?? TaskPriority.MEDIUM,
        deadline: data.deadline ?? null,
        estimatedHours: data.estimatedHours ?? null,
        statusId,
        progress: 0,
        sortOrder,
        assigneeId: data.assigneeId ?? null,
        assignedBy: data.assigneeId ? userId : null,
        createdBy: userId,
      },
      { transaction: tx },
    );

    await createActivityLog(
      organizationId,
      taskId,
      userId,
      TaskActivityAction.SUBTASK_CREATED,
      { subtaskId: record.id, title: record.title },
      tx,
    );

    if (data.assigneeId) {
      await ensureTaskMember(organizationId, record.id, data.assigneeId, tx);
      await createActivityLog(
        organizationId,
        record.id,
        userId,
        TaskActivityAction.ASSIGNED,
        { field: 'assigneeId', old: null, new: data.assigneeId },
        tx,
      );
    }

    const saved = await getSubtaskWithIncludes(record.id, organizationId, tx);
    return saved ? toSubtaskListRow(saved) : toSubtaskListRow(record);
  });

  if (data.assigneeId) {
    completeSubtaskAssignment(organizationId, parent.projectId, created.id, data.assigneeId, userId);
  }
  return created;
}

/**
 * What follows a saved subtask with an assignee: they join the project team, then the assignment notice goes out. Called
 * once the subtask is committed. Giving it to yourself sends nothing (notify skips the actor).
 */
function completeSubtaskAssignment(
  organizationId: string,
  projectId: string,
  subtaskId: string,
  assigneeId: number,
  actorId: number,
): void {
  // They join the team first: whether the notification may name the parent depends on it.
  void addAssigneeToTeam(organizationId, projectId, assigneeId, actorId).finally(() =>
    notifySubtaskAssigned(organizationId, subtaskId, assigneeId, actorId),
  );
}

export async function getSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  subtaskId: string,
) {
  await findSubtask(taskId, subtaskId, organizationId);
  return taskReviewService.getTaskReviewPage(userRole, userId, organizationId, subtaskId);
}

async function getSubtaskWithIncludes(
  subtaskId: string,
  organizationId: string,
  tx?: Transaction,
): Promise<Task | null> {
  return Task.findOne({
    where: { id: subtaskId, organizationId },
    transaction: tx,
    include: [
      { model: TaskStatus, as: 'taskStatus', attributes: SUBTASK_STATUS_ATTRS },
      { model: User, as: 'assignee', attributes: SUBTASK_ASSIGNEE_ATTRS },
      { model: Department, as: 'department', attributes: ['id', 'name', 'code'] },
    ],
  });
}

export async function updateSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  subtaskId: string,
  data: {
    title?: string;
    description?: string;
    priority?: TaskPriority;
    deadline?: string | null;
    assigneeId?: number | null;
    statusId?: string;
    progress?: number;
    estimatedHours?: number | null;
    actualHours?: number | null;
    completed?: boolean;
    sortOrder?: number;
  },
) {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  if (!taskAuthorization.canUpdateSubtask(ctx)) {
    throw new Error('Forbidden');
  }

  const record = await findSubtask(taskId, subtaskId, organizationId);

  // An update answers with the subtask's details, so only someone who may open it can make one.
  if (!mayOpenSubtask(await subtaskScope(userRole, userId, organizationId), record)) {
    throw new Error('Forbidden');
  }

  // Giving a subtask to someone hands them its rights, so project membership alone is not enough to move it: whoever
  // manages the task, the parent's assignee, or the person who delegated this subtask may.
  if (data.assigneeId !== undefined && data.assigneeId !== record.assigneeId) {
    const delegates =
      taskAuthorization.canManageSubtasks(ctx) ||
      ctx.isAssignee ||
      record.assignedBy === userId ||
      record.createdBy === userId;
    if (!delegates) {
      throw new Error('Forbidden');
    }
  }

  // Keeping the current assignee is always fine; only a new one is checked against the rule.
  // The parent's assignee may also take a subtask back and do it themselves.
  const takesOver = ctx.isAssignee && data.assigneeId === userId;
  if (data.assigneeId !== undefined && data.assigneeId !== null && data.assigneeId !== record.assigneeId && !takesOver) {
    await assertAssigneeEligible(organizationId, data.assigneeId, userId, userRole, {
      managesTask: taskAuthorization.canManageSubtasks(ctx),
      projectId: ctx.task!.projectId,
    });
  }

  if (data.statusId !== undefined) {
    data.statusId = await validateStatus(organizationId, data.statusId);
    if (data.statusId !== record.statusId) {
      await assertNotReviewStatus(organizationId, data.statusId);
    }
  }

  // A subtask's due date can be changed but not removed. Older subtasks that never had one still save.
  if (data.deadline !== undefined && !data.deadline && record.deadline) {
    throw new Error('Deadline is required');
  }

  const wasCompleted = record.taskStatus?.isCompleted === true;
  const willComplete = data.completed === true;
  const assignment = subtaskAssignmentChange(record.assigneeId ?? null, data.assigneeId);

  const before = snapshotOf(record);

  const updated = await sequelize.transaction(async (tx: Transaction) => {
    // A changed due date may not pass the parent's. The project is locked first, then the parent, then this subtask.
    if (data.deadline !== undefined && !sameDay(data.deadline, record.deadline)) {
      await lockProjectForDeadlines(organizationId, record.projectId, tx);
      await assertSubtaskWithinParent(organizationId, taskId, data.deadline, tx);
    }
    const updates: Record<string, unknown> = {};
    if (data.title !== undefined) updates.title = data.title;
    if (data.description !== undefined) updates.description = data.description;
    if (data.priority !== undefined) updates.priority = data.priority;
    if (data.deadline !== undefined) updates.deadline = data.deadline;
    if (data.assigneeId !== undefined) {
      updates.assigneeId = data.assigneeId;
      if (data.assigneeId !== record.assigneeId) {
        updates.assignedBy = data.assigneeId ? await assignerAfter(record, data.assigneeId, userId, tx) : null;
      }
    }
    if (data.progress !== undefined) updates.progress = data.progress;
    if (data.estimatedHours !== undefined) updates.estimatedHours = data.estimatedHours;
    if (data.actualHours !== undefined) updates.actualHours = data.actualHours;
    if (data.sortOrder !== undefined) updates.sortOrder = data.sortOrder;

    // The checkbox, a status edit and a progress of 100 are all held to the same review rules.
    const finishing = data.progress !== undefined && data.progress >= 100 && (record.progress ?? 0) < 100;
    const statusTouched = data.completed !== undefined || data.statusId !== undefined || finishing;
    if (statusTouched) {
      await lockOpenProject(organizationId, record.projectId, tx);
      const locked = await lockTaskForStatus(organizationId, record.id, tx);
      const current = await TaskStatus.findOne({ where: { id: locked.statusId, organizationId }, transaction: tx });
      let target: string | undefined;
      if (data.completed !== undefined) {
        // Ticking a completed subtask, or unticking an open one, changes nothing.
        if (data.completed !== (current?.isCompleted === true)) {
          target = data.completed
            ? (await getCompletedStatus(organizationId)).id
            : await resolveTaskStatus(organizationId);
        }
      } else if (data.statusId !== undefined && data.statusId !== locked.statusId) {
        const requested = await TaskStatus.findOne({
          where: { id: data.statusId, organizationId },
          transaction: tx,
        });
        // A saved form resends the status it was opened with. It must not move a subtask out of Under Review, and
        // saving the other fields still works. Asking to complete it is refused below.
        const staleForm =
          requested?.isCompleted !== true &&
          !subtaskStatusEditAllowed({
            currentStatusId: locked.statusId,
            currentStatusName: current?.name,
            requestedStatusId: data.statusId,
            completionRequested: false,
          });
        if (!staleForm) target = data.statusId;
      }
      if (target !== undefined) {
        // The review and completion rules speak first, so their messages stay the same. Then beginning work belongs to
        // the subtask's own assignee, not to whoever may manage the parent task.
        await assertStatusChangeAllowed(organizationId, locked, target, tx);
        const targetStatus = await TaskStatus.findOne({ where: { id: target, organizationId }, transaction: tx });
        if (
          startWorkRefusal({
            isAssignee: record.assigneeId === userId,
            currentName: current?.name,
            targetName: targetStatus?.name ?? '',
          })
        ) {
          throw new Error('Forbidden');
        }
        updates.statusId = target;
      }
      if (finishing) {
        await assertCompletionAllowed(organizationId, locked, tx);
      }
    }

    if (Object.keys(updates).length > 0) {
      // Whoever holds the subtask now decides: a request from the person it was just taken from is refused, and two
      // reassignments made at once do not overwrite each other.
      const held = await lockTaskForStatus(organizationId, record.id, tx);
      if (held.assigneeId !== record.assigneeId) {
        throw new Error('The task changed while you were deciding. Reload and try again.');
      }
      await record.update(updates, { transaction: tx });
    }
    if (assignment.notifyUserId !== null || assignment.releaseUserId !== null) {
      await createActivityLog(
        organizationId,
        record.id,
        userId,
        TaskActivityAction.OWNER_CHANGED,
        { field: 'assigneeId', old: assignment.releaseUserId, new: data.assigneeId ?? null },
        tx,
      );
    }

    if (!wasCompleted && willComplete) {
      await createActivityLog(
        organizationId,
        taskId,
        userId,
        TaskActivityAction.SUBTASK_COMPLETED,
        { subtaskId: record.id, title: record.title },
        tx,
      );
    }

    // The previous assignee loses the subtask: their membership ends, so it leaves their list and their access.
    if (assignment.releaseUserId !== null) {
      await TaskMember.destroy({ where: { taskId: record.id, userId: assignment.releaseUserId }, transaction: tx });
    }
    if (data.assigneeId !== undefined && data.assigneeId !== null) {
      await ensureTaskMember(organizationId, record.id, data.assigneeId, tx);
    }

    const saved = await getSubtaskWithIncludes(record.id, organizationId, tx);
    return saved ? toSubtaskListRow(saved) : toSubtaskListRow(record);
  });

  const revisions = await tasksNeedingRevision(organizationId, [
    { id: updated.id, statusName: updated.status?.name as string | undefined },
  ]);
  updated.needsRevision = revisions.has(updated.id);

  // Told only when the assignee actually changed. Unrelated edits send nothing.
  if (assignment.notifyUserId !== null) {
    const assigneeId = assignment.notifyUserId;
    void addAssigneeToTeam(organizationId, ctx.task!.projectId, assigneeId, userId).finally(() =>
      notifySubtaskAssigned(organizationId, record.id, assigneeId, userId),
    );
  }
  if (assignment.releaseUserId !== null) {
    void notifyAssignmentRemoved(organizationId, record.id, assignment.releaseUserId, userId);
  }
  // The checkbox and the status field are both a choice of status; the stored values show what actually changed.
  void notifyTaskEdited(organizationId, record.id, userId, before, snapshotOf(record), {
    statusChosen: true,
    except: assignment.notifyUserId !== null ? [assignment.notifyUserId] : [],
  });
  return updated;
}

export async function deleteSubtask(
  userRole: Role,
  userId: number,
  organizationId: string,
  taskId: string,
  subtaskId: string,
): Promise<void> {
  const ctx = await taskAuthorization.resolve({ userRole, userId, organizationId, taskId });

  const record = await findSubtask(taskId, subtaskId, organizationId);

  // The task's assignee may remove the subtasks they created themselves.
  const ownSubtask = taskAuthorization.canAddSubtasks(ctx) && record.createdBy === userId;
  if (!taskAuthorization.canManageSubtasks(ctx) && !ownSubtask) {
    throw new Error('Forbidden');
  }

  const deleted = await deletionFacts(organizationId, record.id);
  const storageKeys = await sequelize.transaction(async (tx: Transaction) =>
    destroyTasksWithDependents(tx, organizationId, [record.id]),
  );
  void notifyTaskDeleted(organizationId, userId, deleted);
  await removeStoredFiles(organizationId, storageKeys);
}