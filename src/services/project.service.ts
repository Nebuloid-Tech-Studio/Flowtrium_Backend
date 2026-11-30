import crypto from 'crypto';
import { Op, QueryTypes, Transaction, literal, type ProjectionAlias } from 'sequelize';
import sequelize from '../config/database';
import { recordActivity } from './activity-event.service';
import {
  ProjectEvent,
  deletedProjectFacts,
  notifyProjectChanged,
  notifyProjectCreated,
  notifyProjectDeleted,
} from './task-notifications.service';
import { ValueChange, formatDay } from './notification-messages';
import { destroyTasksWithDependents, removeStoredFiles } from './task-deletion.service';
import { Project } from '../models/project.model';
import { ProjectCoManager } from '../models/project-co-manager.model';
import {
  coManagedProjectIds,
  managedOrCoManagedProjectIds,
} from './project-co-manager.service';
import { Task } from '../models/task.model';
import { TaskStatus } from '../models/task-status.model';
import { User } from '../models/user.model';
import { ProjectStatus } from '../models/project-status.model';
import { Department } from '../models/department.model';
import { ProjectTemplate } from '../models/project-template.model';
import { ProjectTemplateTask } from '../models/project-template-task.model';
import { Role } from '../models/role.model';
import { Role as RoleEnum, TaskType, ProjectStatus as ProjectStatusEnum, ProjectPriority, ProjectVisibility, ProjectApprovalState } from '../types';
import { getProjectCreationDefaults } from './project-defaults.service';
import { progressFromUnits, unitTotalsFromTask } from './task-progress.service';
import { TaskAuthorizationService } from './task-authorization.service';
import { countProjectFiles } from './asset-library';
import { ProjectLifecycle } from './project-summary-rules';
import { completedStatusIds, lifecycleWhere, projectStateFrom, projectStateOf } from './project-state';
import {
  NO_OPEN_PROJECT_STATUS,
  PROJECT_ALREADY_COMPLETED,
  ProjectCompletionBlockedError,
  hasBlockers,
  projectCompletionBlockers,
} from './project-completion';
import { subtaskScope } from './task-visibility';

interface ProjectQuery {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  lifecycle?: ProjectLifecycle;
  statusId?: string;
  priority?: string;
  projectType?: string;
  visibility?: string;
  approvalState?: string;
  departmentId?: number;
  archived?: boolean;
  sort?: string;
  order?: 'ASC' | 'DESC';
}

interface CreateProjectInput {
  name: string;
  description?: string;
  priority?: ProjectPriority;
  managerId?: number;
  startDate?: string;
  deadline?: string;
  endDate?: string;
  projectType?: string;
  departmentId?: number;
  templateId?: string;
  visibility?: ProjectVisibility;
  estimatedDuration?: number;
}

interface UpdateProjectInput {
  status?: ProjectStatusEnum;
  name?: string;
  description?: string;
  priority?: ProjectPriority;
  managerId?: number;
  startDate?: string;
  endDate?: string;
  deadline?: string;
  projectType?: string;
  departmentId?: number | null;
  templateId?: string | null;
  visibility?: ProjectVisibility;
  estimatedDuration?: number | null;
  actualCompletionDate?: string | null;
  progress?: number;
  approvalState?: ProjectApprovalState;
  statusId?: string;
}

function generateProjectCode(): string {
  return 'PRJ-' + crypto.randomBytes(4).toString('hex').toUpperCase();
}

const TASK_PROGRESS_ATTRIBUTES: ProjectionAlias[] = [
  [
    literal(
      '(SELECT COUNT(*)::int FROM "tasks" "sub" WHERE "sub"."parentTaskId" = "Task"."id")',
    ),
    'subtaskCount',
  ],
  [
    literal(
      '(SELECT COUNT(*)::int FROM "tasks" "sub" JOIN "task_statuses" "ts" ON "ts"."id" = "sub"."statusId" WHERE "sub"."parentTaskId" = "Task"."id" AND "ts"."isCompleted" = true)',
    ),
    'completedSubtasks',
  ],
];

function unitsForProjectRows(rows: Task[]): Array<{ total: number; completed: number }> {
  return rows
    .filter((row) => row.parentTaskId === null && row.taskType === TaskType.TASK)
    .map((row) =>
      unitTotalsFromTask({
        subtaskCount: Number((row as any).subtaskCount) || 0,
        completedSubtasks: Number((row as any).completedSubtasks) || 0,
        progress: Number(row.progress) || 0,
        isCompleted: row.taskStatus?.isCompleted === true,
      }),
    );
}

async function resolveStatusId(organizationId: string): Promise<string> {
  const defaultStatus = await ProjectStatus.findOne({
    where: { organizationId, isDefault: true },
    order: [['sortOrder', 'ASC']],
  });
  if (defaultStatus) return defaultStatus.id;

  const firstStatus = await ProjectStatus.findOne({
    where: { organizationId },
    order: [['sortOrder', 'ASC']],
  });
  if (firstStatus) return firstStatus.id;

  const anyStatus = await ProjectStatus.findOne({ order: [['sortOrder', 'ASC']] });
  if (anyStatus) return anyStatus.id;

  throw new Error('No project status found');
}

async function getProjectManagers(organizationId: string) {
  // Owner and Manager are shared system roles, not roles owned by the organization.
  const managerRoles = await Role.findAll({
    where: {
      isSystem: true,
      organizationId: null,
      name: { [Op.in]: ['Owner', 'Manager'] },
    },
    attributes: ['id'],
  });
  const roleIds = managerRoles.map((r) => r.id);
  if (roleIds.length === 0) return [];

  return User.findAll({
    where: {
      organizationId,
      roleId: { [Op.in]: roleIds },
      status: 'ACTIVE',
      deletionScheduledFor: null,
    },
    attributes: ['id', 'firstName', 'lastName', 'email', 'avatar', 'designation'],
    include: [{ model: Role, attributes: ['id', 'name'] }],
    order: [['firstName', 'ASC']],
  });
}

/** Only an active, built-in Owner or Manager can be put in charge of a project. */
async function isEligibleProjectManager(organizationId: string, userId: number): Promise<boolean> {
  const managers = await getProjectManagers(organizationId);
  return managers.some((manager) => manager.id === userId);
}

export async function getCreateProjectData(
  organizationId: string,
  viewer?: { userId: number; role: RoleEnum },
) {
  const defaults = await getProjectCreationDefaults(organizationId);

  const departments = await Department.findAll({
    where: { organizationId, status: 'ACTIVE' },
    attributes: ['id', 'name', 'code', 'status'],
    order: [['name', 'ASC']],
  });

  let managers = await getProjectManagers(organizationId);

  if (defaults.projectManager) {
    const alreadyInList = managers.some((m) => m.id === defaults.projectManager!.id);
    if (!alreadyInList) {
      const pm = await User.findByPk(defaults.projectManager.id, {
        attributes: ['id', 'firstName', 'lastName', 'email', 'avatar', 'designation'],
        include: [{ model: Role, attributes: ['id', 'name'] }],
      });
      if (pm) managers.push(pm);
    }
  }

  // A Manager always manages the projects they create, so they are offered nobody else:
  // not the Owner, and not other Managers.
  if (viewer?.role === RoleEnum.MANAGER) {
    managers = managers.filter((m) => m.id === viewer.userId);
    // ...and the form starts with them already chosen.
    const self = managers[0];
    defaults.projectManager = self
      ? { id: self.id, firstName: self.firstName, lastName: self.lastName, email: self.email, avatar: self.avatar }
      : null;
  }

  const templates = await ProjectTemplate.findAll({
    where: { organizationId },
    attributes: ['id', 'name', 'description', 'category'],
    order: [['name', 'ASC']],
  });

  const templateIds = templates.map((t) => t.id);
  const taskCountMap: Record<string, number> = {};
  if (templateIds.length > 0) {
    const taskCountResults = await ProjectTemplateTask.findAll({
      attributes: [
        'templateId',
        [sequelize.fn('COUNT', sequelize.col('id')), 'taskCount'],
      ],
      where: { templateId: { [Op.in]: templateIds } },
      group: ['templateId'],
    });
    taskCountResults.forEach((r) => {
      const row = r.toJSON() as { templateId: string; taskCount: string };
      taskCountMap[row.templateId] = Number(row.taskCount);
    });
  }

  const templatesWithCount = templates.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    category: t.category,
    defaultTaskCount: taskCountMap[t.id] || 0,
  }));

  return {
    defaults: {
      priority: defaults.priority,
      visibility: defaults.visibility,
      projectManager: defaults.projectManager,
      department: defaults.department,
    },
    templates: templatesWithCount,
    departments,
    projectManagers: managers,
    statuses: defaults.projectStatuses,
    approvalWorkflow: defaults.approvalWorkflow,
    workingSchedule: defaults.workingSchedule,
  };
}

export async function createProject(
  currentUserRole: RoleEnum,
  currentUserId: number,
  organizationId: string,
  data: CreateProjectInput,
) {
  if (currentUserRole !== RoleEnum.OWNER && currentUserRole !== RoleEnum.MANAGER) {
    throw new Error('Forbidden');
  }

  const defaults = await getProjectCreationDefaults(organizationId);

  // Managers only see the projects they manage, so a project a Manager creates is theirs to manage.
  let managerId = currentUserRole === RoleEnum.MANAGER ? currentUserId : data.managerId;
  if (!managerId) {
    if (!defaults.projectManager) {
      throw new Error('No default project manager configured. Please specify a manager.');
    }
    managerId = defaults.projectManager.id;
  }

  if (!(await isEligibleProjectManager(organizationId, managerId))) {
    throw new Error('Manager not found in your organization');
  }

  let departmentId = data.departmentId;
  if (!departmentId && defaults.department) {
    departmentId = defaults.department.id;
  }

  if (departmentId) {
    const dept = await Department.findOne({ where: { id: departmentId, organizationId } });
    if (!dept) {
      throw new Error('Department not found in your organization');
    }
  }

  if (data.templateId) {
    const template = await ProjectTemplate.findOne({ where: { id: data.templateId, organizationId } });
    if (!template) {
      throw new Error('Template not found in your organization');
    }
  }

  if (data.startDate && data.endDate && new Date(data.endDate) < new Date(data.startDate)) {
    throw new Error('End date must be on or after start date');
  }

  const endDate = data.endDate || data.deadline || null;

  const project = await Project.create({
    name: data.name,
    description: data.description,
    priority: data.priority || (defaults.priority as ProjectPriority) || ProjectPriority.MEDIUM,
    managerId,
    startDate: data.startDate || null,
    deadline: data.deadline || null,
    endDate,
    projectType: data.projectType || null,
    departmentId: departmentId || null,
    templateId: data.templateId || null,
    visibility: data.visibility || (defaults.visibility as ProjectVisibility) || ProjectVisibility.PRIVATE,
    estimatedDuration: data.estimatedDuration || null,
    organizationId,
    ownerId: currentUserId,
    projectCode: generateProjectCode(),
    statusId: await resolveStatusId(organizationId),
    progress: 0,
    approvalState: ProjectApprovalState.NOT_REQUIRED,
    createdBy: currentUserId,
  });

  void recordActivity({
    organizationId,
    userId: currentUserId,
    action: 'PROJECT_CREATED',
    projectId: project.id,
    subject: project.name,
  });
  void notifyProjectCreated(organizationId, project.id, currentUserId);
  return project;
}

/**
 * The projects a staff member (anyone who is not an Owner or Manager) may see: those they are
 * a member of, and those holding a task assigned to them.
 */
export async function staffProjectIds(organizationId: string, userId: number): Promise<string[]> {
  const rows = await sequelize.query<{ projectId: string }>(
    `SELECT "projectId" FROM "project_members" WHERE "organizationId" = :organizationId AND "userId" = :userId
     UNION
     SELECT "projectId" FROM "tasks" WHERE "organizationId" = :organizationId AND "assigneeId" = :userId`,
    { replacements: { organizationId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.projectId);
}

/** Whether this person may open this project: Owner sees every project; a Manager only the ones they run; everyone else only where they are a member or assignee. */
export async function canViewProject(
  currentUserRole: RoleEnum,
  currentUserId: number,
  organizationId: string,
  project: { id: string; managerId: number | null },
): Promise<boolean> {
  if (currentUserRole === RoleEnum.OWNER) return true;
  if (currentUserRole === RoleEnum.MANAGER) {
    if (project.managerId === currentUserId) return true;
    const coProjects = await coManagedProjectIds(organizationId, currentUserId);
    return coProjects.includes(project.id);
  }
  const visible = await staffProjectIds(organizationId, currentUserId);
  return visible.includes(project.id);
}

export async function getProjects(
  currentUserRole: RoleEnum,
  currentUserId: number,
  organizationId: string,
  query: ProjectQuery,
) {
  const page = query.page || 1;
  const limit = query.limit || 20;
  const offset = (page - 1) * limit;

  const where: any = { organizationId };

  if (currentUserRole === RoleEnum.MANAGER) {
    where.id = { [Op.in]: await managedOrCoManagedProjectIds(organizationId, currentUserId) };
  } else if (currentUserRole !== RoleEnum.OWNER) {
    where.id = { [Op.in]: await staffProjectIds(organizationId, currentUserId) };
  }

  if (query.search) {
    where[Op.or] = [
      { name: { [Op.iLike]: `%${query.search}%` } },
      { description: { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  if (query.status) {
    where.status = query.status;
  }

  if (query.statusId) {
    where.statusId = query.statusId;
  }

  if (query.priority) {
    where.priority = query.priority;
  }

  if (query.projectType) {
    where.projectType = query.projectType;
  }

  if (query.visibility) {
    where.visibility = query.visibility;
  }

  if (query.approvalState) {
    where.approvalState = query.approvalState;
  }

  if (query.departmentId) {
    where.departmentId = query.departmentId;
  }

  const completedIds = await completedStatusIds(organizationId);
  if (query.lifecycle) {
    // Composed with AND, so it cannot replace the viewer's scope, the search or the status filter.
    where[Op.and] = [lifecycleWhere(query.lifecycle, completedIds)];
  } else if (query.archived === true) {
    where.archivedAt = { [Op.ne]: null };
  } else {
    where.archivedAt = null;
  }

  const sortField = query.sort || 'createdAt';
  const sortOrder = query.order || 'DESC';

  const { rows, count } = await Project.findAndCountAll({
    where,
    limit,
    offset,
    order: [[sortField, sortOrder]],
    include: [
      { model: User, as: 'manager', attributes: ['id', 'name', 'email'] },
      { model: User, as: 'creator', attributes: ['id', 'name', 'email'] },
      { model: User, as: 'owner', attributes: ['id', 'name', 'email'] },
      { model: ProjectStatus, as: 'projectStatus', attributes: ['id', 'name', 'color'] },
      { model: Department, as: 'department', attributes: ['id', 'name'] },
      { model: ProjectTemplate, as: 'template', attributes: ['id', 'name'] },
    ],
  });

  const projectIds = rows.map((p) => p.id);

  let taskRows: Task[] = [];
  if (projectIds.length > 0) {
    taskRows = await Task.findAll({
      where: {
        organizationId,
        projectId: { [Op.in]: projectIds },
      },
      attributes: { include: TASK_PROGRESS_ATTRIBUTES },
      include: [
        { model: TaskStatus, as: 'taskStatus', attributes: ['id', 'isCompleted'] },
      ],
    });
  }

  const tasksByProject = new Map<string, Task[]>();
  for (const task of taskRows) {
    const list = tasksByProject.get(task.projectId) || [];
    list.push(task);
    tasksByProject.set(task.projectId, list);
  }

  const memberScope = await new TaskAuthorizationService().resolveGlobalAccess(
    currentUserRole,
    currentUserId,
    organizationId,
  );
  const fileCounts = await countProjectFiles(
    organizationId,
    projectIds,
    memberScope === null
      ? null
      : {
          projectIds: memberScope,
          userId: currentUserId,
          subtasks: await subtaskScope(currentUserRole, currentUserId, organizationId),
        },
  );

  for (const p of rows) {
    const projectTasks = tasksByProject.get(p.id) || [];
    (p as any).progress = progressFromUnits(unitsForProjectRows(projectTasks));
    p.setDataValue('fileCount' as any, fileCounts.get(p.id)?.fileCount ?? 0);
    p.setDataValue('lifecycle' as any, projectStateFrom(p, completedIds).lifecycle);
  }

  return {
    projects: rows,
    pagination: {
      page,
      limit,
      total: count,
      totalPages: Math.ceil(count / limit),
    },
  };
}

export async function getProjectById(
  currentUserRole: RoleEnum,
  currentUserId: number,
  organizationId: string,
  projectId: string,
) {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    include: [
      { model: User, as: 'manager', attributes: ['id', 'name', 'email'] },
      { model: User, as: 'creator', attributes: ['id', 'name', 'email'] },
      { model: User, as: 'owner', attributes: ['id', 'name', 'email'] },
      { model: User, as: 'updater', attributes: ['id', 'name', 'email'] },
      { model: ProjectStatus, as: 'projectStatus', attributes: ['id', 'name', 'color'] },
      { model: Department, as: 'department', attributes: ['id', 'name'] },
      { model: ProjectTemplate, as: 'template', attributes: ['id', 'name'] },
    ],
  });

  if (!project) {
    throw new Error('Project not found');
  }

  if (currentUserRole === RoleEnum.MANAGER && !(await canViewProject(currentUserRole, currentUserId, organizationId, project))) {
    throw new Error('Forbidden');
  }
  if (currentUserRole !== RoleEnum.OWNER && currentUserRole !== RoleEnum.MANAGER) {
    const visible = await staffProjectIds(organizationId, currentUserId);
    if (!visible.includes(project.id)) {
      throw new Error('Project not found');
    }
  }

  // Progress is worked out the same way as on the projects list, not read from the stored column.
  const projectTasks = await Task.findAll({
    where: { organizationId, projectId: project.id },
    attributes: { include: TASK_PROGRESS_ATTRIBUTES },
    include: [{ model: TaskStatus, as: 'taskStatus', attributes: ['id', 'isCompleted'] }],
  });
  project.setDataValue('progress', progressFromUnits(unitsForProjectRows(projectTasks)));
  project.setDataValue('lifecycle' as any, (await projectStateOf(organizationId, project)).lifecycle);

  return project;
}

export async function updateProject(
  currentUserRole: RoleEnum,
  currentUserId: number,
  organizationId: string,
  projectId: string,
  data: UpdateProjectInput,
) {
  if (currentUserRole !== RoleEnum.OWNER && currentUserRole !== RoleEnum.MANAGER) {
    throw new Error('Forbidden');
  }

  let project = (await Project.findOne({
    where: { id: projectId, organizationId },
  })) as Project;

  if (!project) {
    throw new Error('Project not found');
  }

  if (currentUserRole === RoleEnum.MANAGER && project.managerId !== currentUserId) {
    throw new Error('Forbidden');
  }

  if (data.managerId && data.managerId !== project.managerId) {
    // Handing a project to someone else is the Owner's decision; a Manager cannot give away
    // (or reassign) the project they run.
    if (currentUserRole !== RoleEnum.OWNER) {
      throw new Error('Forbidden');
    }
    if (!(await isEligibleProjectManager(organizationId, data.managerId))) {
      throw new Error('Manager not found');
    }
  }

  // Archiving stamps who did it and when; restoring clears those stamps again. The completion date belongs to the
  // completion itself, so a request cannot set it on a project that is not completed.
  const { status, actualCompletionDate, ...rest } = data;
  let previousStatus = project.status;
  let before = project.toJSON() as Record<string, unknown>;
  let stateBefore = { completed: false, archived: false };

  await sequelize.transaction(async (tx: Transaction) => {
    // The row lock makes two completion requests run one after the other: the second one finds it completed.
    const locked = await Project.findOne({
      where: { id: projectId, organizationId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!locked) {
      throw new Error('Project not found');
    }
    project = locked;
    previousStatus = locked.status;
    before = locked.toJSON() as Record<string, unknown>;

    // Completed by its status or by a custom status marked completed: both lock, and both are reopened.
    stateBefore = await projectStateOf(organizationId, locked, tx);
    const wasCompleted = stateBefore.completed;
    if (status === ProjectStatusEnum.COMPLETED && wasCompleted && Object.keys(rest).length === 0) {
      throw new Error(PROJECT_ALREADY_COMPLETED);
    }

    // A custom project status marked "completed" counts as completing too, so it is held to the same requirements.
    const requestedStatus =
      rest.statusId && rest.statusId !== locked.statusId
        ? await ProjectStatus.findOne({ where: { id: rest.statusId, organizationId }, transaction: tx })
        : null;
    const completing =
      !wasCompleted && (status === ProjectStatusEnum.COMPLETED || requestedStatus?.isCompleted === true);
    if (completing) {
      const blockers = await projectCompletionBlockers(organizationId, projectId, tx);
      if (hasBlockers(blockers)) {
        throw new ProjectCompletionBlockedError(blockers);
      }
    }

    const statusChanges: Record<string, unknown> = {};
    if (status !== undefined) {
      statusChanges.status = status;
      if (status === ProjectStatusEnum.ARCHIVED) {
        statusChanges.archivedAt = new Date();
        statusChanges.archivedBy = currentUserId;
      } else if (locked.status === ProjectStatusEnum.ARCHIVED) {
        statusChanges.archivedAt = null;
        statusChanges.archivedBy = null;
      }
    }

    if (status === ProjectStatusEnum.COMPLETED && !wasCompleted) {
      statusChanges.actualCompletionDate = actualCompletionDate || new Date().toISOString().slice(0, 10);
    } else if (status !== undefined && status !== ProjectStatusEnum.COMPLETED && status !== ProjectStatusEnum.ARCHIVED) {
      // Reopening (or restoring): the project is no longer complete. Its tasks, their approvals and history are not
      // touched; they simply become editable again.
      statusChanges.actualCompletionDate = null;
      const currentCustom = await ProjectStatus.findOne({
        where: { id: locked.statusId, organizationId },
        transaction: tx,
      });
      // A custom completed status would keep the project completed, so it moves to an open one. Sending the current
      // status back, as an edit may, is not a choice of status.
      const keepsStatus = !rest.statusId || rest.statusId === locked.statusId;
      if (keepsStatus && currentCustom?.isCompleted) {
        const open = await ProjectStatus.findOne({
          where: { organizationId, isCompleted: false },
          order: [['isArchived', 'ASC'], ['isDefault', 'DESC'], ['sortOrder', 'ASC']],
          transaction: tx,
        });
        if (!open) throw new Error(NO_OPEN_PROJECT_STATUS);
        statusChanges.statusId = open.id;
      }
    } else if (actualCompletionDate !== undefined && wasCompleted) {
      statusChanges.actualCompletionDate = actualCompletionDate;
    }

    await locked.update({ ...rest, ...statusChanges, updatedBy: currentUserId }, { transaction: tx });
  });

  const base = { organizationId, userId: currentUserId, projectId: project.id, subject: project.name };
  if (status !== undefined && status !== previousStatus) {
    const action =
      status === ProjectStatusEnum.ARCHIVED
        ? 'PROJECT_ARCHIVED'
        : previousStatus === ProjectStatusEnum.ARCHIVED
          ? 'PROJECT_RESTORED'
          : 'PROJECT_STATUS_CHANGED';
    void recordActivity({ ...base, action, details: { from: previousStatus, to: status } });
  }
  const changedFields = Object.keys(rest).filter(
    (key) => String(before[key] ?? '') !== String((rest as Record<string, unknown>)[key] ?? ''),
  );
  if (changedFields.length > 0) {
    void recordActivity({ ...base, action: 'PROJECT_UPDATED', details: { fields: changedFields } });
  }

  // The team hears about it, once, in terms of what changed. Completion and archiving are named as such.
  const stateAfter = await projectStateOf(organizationId, project);
  const event: ProjectEvent | null =
    stateAfter.archived !== stateBefore.archived
      ? stateAfter.archived
        ? 'archived'
        : 'restored'
      : stateAfter.completed !== stateBefore.completed
        ? stateAfter.completed
          ? 'completed'
          : 'reopened'
        : null;
  const changes: ValueChange[] = [];
  if (!event && status !== undefined && status !== previousStatus) {
    changes.push({ field: 'status', from: statusLabel(previousStatus), to: statusLabel(status) });
  }
  const dueBefore = String(before.deadline ?? before.endDate ?? '').slice(0, 10);
  const dueAfter = String(project.deadline ?? project.endDate ?? '').slice(0, 10);
  if (dueBefore !== dueAfter) {
    changes.push({ field: 'deadline', from: formatDay(dueBefore), to: formatDay(dueAfter) });
  }
  if (project.priority !== before.priority) {
    changes.push({ field: 'priority', from: statusLabel(before.priority), to: statusLabel(project.priority) });
  }
  // Said above or in their own notification, or not something the team needs named.
  const saidElsewhere = new Set(['managerId', 'deadline', 'endDate', 'priority', ...(event ? ['statusId'] : [])]);
  const otherFields = changedFields
    .filter((key) => !HIDDEN_FIELDS.has(key) && !saidElsewhere.has(key))
    .map(fieldLabel);
  const previousManagerId = before.managerId as number | null;
  void notifyProjectChanged(organizationId, project.id, currentUserId, {
    event,
    changes,
    otherFields,
    previousManagerId: previousManagerId !== project.managerId ? previousManagerId : undefined,
  });
  return project;
}

const HIDDEN_FIELDS = new Set(['updatedBy', 'archivedAt', 'archivedBy']);

function statusLabel(status: unknown): string {
  return String(status ?? '')
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** "endDate" -> "end date", "managerId" -> "manager". */
function fieldLabel(key: string): string {
  return key
    .replace(/Id$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
}

export async function deleteProject(
  currentUserRole: RoleEnum,
  currentUserId: number,
  organizationId: string,
  projectId: string,
) {
  // Deletion is the Owner's decision. A project manager asks for it (deletion request) instead.
  if (currentUserRole !== RoleEnum.OWNER) {
    throw new Error('Forbidden');
  }

  const project = await Project.findOne({
    where: { id: projectId, organizationId },
  });

  if (!project) {
    throw new Error('Project not found');
  }

  const deleted = await deletedProjectFacts(organizationId, project.id);
  const storageKeys = await sequelize.transaction(async (tx: Transaction) => {
    const tasks = await Task.findAll({
      where: { organizationId, projectId: project.id },
      attributes: ['id'],
      transaction: tx,
    });
    const keys = await destroyTasksWithDependents(
      tx,
      organizationId,
      tasks.map((t) => t.id),
    );
    await ProjectCoManager.destroy({ where: { organizationId, projectId: project.id }, transaction: tx });
    await project.destroy({ transaction: tx });
    return keys;
  });
  void notifyProjectDeleted(organizationId, currentUserId, deleted);
  await removeStoredFiles(organizationId, storageKeys);

  void recordActivity({
    organizationId,
    userId: currentUserId,
    action: 'PROJECT_DELETED',
    projectId: project.id,
    subject: project.name,
  });
}
