import { Op } from 'sequelize';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { Task } from '../models/task.model';
import { TaskMember } from '../models/task-member.model';
import { User } from '../models/user.model';
import { Role as RoleModel } from '../models/role.model';
import { Role as RoleEnum } from '../types';
import { completedStatusIds, projectStateFrom, projectStateOf } from './project-state';
import { PROJECT_ARCHIVED_LOCKED, PROJECT_COMPLETED_LOCKED, canOfferStartWork } from './task-status-rules';
import {
  coManagedProjectIds,
  coManagerPermissionsFor,
  coManagerPermissionsForProjects,
  CoManagerPermissionKey,
  CoManagerPermissions,
} from './project-co-manager.service';

async function ownerUserIds(organizationId: string): Promise<number[]> {
  const owners = await User.findAll({
    where: { organizationId, status: 'ACTIVE' },
    attributes: ['id'],
    include: [{ model: RoleModel, attributes: [], where: { name: 'Owner', isSystem: true } }],
  });
  return owners.map((u) => u.id);
}

async function isOwnerUser(organizationId: string, userId: number): Promise<boolean> {
  const owner = await User.findOne({
    where: { id: userId, organizationId, status: 'ACTIVE' },
    attributes: ['id'],
    include: [{ model: RoleModel, attributes: [], where: { name: 'Owner', isSystem: true } }],
  });
  return owner !== null;
}

export enum ProjectMemberRole {
  OWNER = 'OWNER',
  MANAGER = 'MANAGER',
  MEMBER = 'MEMBER',
  VIEWER = 'VIEWER',
}

export interface ResolveAccessParams {
  userRole: RoleEnum;
  userId: number;
  organizationId: string;
  projectId?: string;
  taskId?: string;
}

export interface TaskAccessContext {
  userRole: RoleEnum;
  userId: number;
  organizationId: string;
  project: Project | null;
  task: Task | null;
  projectRole: ProjectMemberRole | null;
  isProjectMember: boolean;
  isTaskMember: boolean;
  isAssignee: boolean;
  assignedById?: number | null;
  assignerIsOwner?: boolean;
  projectCompleted?: boolean;
  /** An archived project takes no new tasks. */
  projectArchived?: boolean;
  /** Set when this person is a co-manager of the project: each permission is granted separately. */
  coManager?: CoManagerPermissions | null;
  /** This person is the assignee of the parent task of this subtask. Set by resolve(); false in list contexts. */
  parentAssignee?: boolean;
}

export interface TaskPermissions {
  canEdit: boolean;
  canDelete: boolean;
  canAssign: boolean;
  canComment: boolean;
  canUpload: boolean;
  canManageMembers: boolean;
  canChangeStatus: boolean;
  /** May begin the work: only the assignee, on work waiting to start. Drives the Start work button; the server enforces it on every write. */
  canStartWork: boolean;
  canUpdateProgress: boolean;
  /** May split the task into subtasks: whoever manages the task, or the person it is assigned to. */
  canAddSubtasks: boolean;
}

export class TaskAuthorizationService {
  public async resolve(params: ResolveAccessParams): Promise<TaskAccessContext> {
    const { userRole, userId, organizationId, projectId, taskId } = params;

    let task: Task | null = null;
    let resolvedProjectId = projectId;

    if (taskId) {
      task = await Task.findOne({ where: { id: taskId, organizationId } });
      if (!task) {
        throw new Error('Task not found');
      }
      resolvedProjectId = task.projectId;
    }

    let project: Project | null = null;
    if (resolvedProjectId) {
      project = await Project.findOne({ where: { id: resolvedProjectId, organizationId } });
      if (!project) {
        throw new Error(taskId ? 'Task not found' : 'Project not found');
      }
    }

    const projectMember = resolvedProjectId
      ? await ProjectMember.findOne({ where: { projectId: resolvedProjectId, userId } })
      : null;
    const isTaskMember = !!taskId
      ? !!(await TaskMember.findOne({ where: { taskId, userId } }))
      : false;
    const assignedById = task?.assignedBy ?? null;
    const assignerIsOwner = assignedById !== null && (await isOwnerUser(organizationId, assignedById));
    const coManager = resolvedProjectId
      ? await coManagerPermissionsFor(organizationId, resolvedProjectId, userId)
      : null;

    const state = project ? await projectStateOf(organizationId, project) : null;
    const parent = task?.parentTaskId
      ? await Task.findOne({ where: { id: task.parentTaskId, organizationId }, attributes: ['assigneeId'] })
      : null;
    const parentAssignee = !!parent && parent.assigneeId === userId;

    return this.contextFrom(
      { userRole, userId, organizationId },
      { task, project, projectMember, isTaskMember, assignerIsOwner, coManager, state, parentAssignee },
    );
  }

  /**
   * The same context `resolve` builds, for many tasks of one organization at once, so that lists apply exactly the
   * rules the single-task endpoints enforce. The tasks must carry assigneeId, assignedBy, createdBy, parentTaskId and
   * projectId. A task whose project no longer exists has no context, as `resolve` would refuse it.
   */
  public async resolveMany(
    viewer: { userRole: RoleEnum; userId: number; organizationId: string },
    tasks: Task[],
  ): Promise<Map<string, TaskAccessContext>> {
    const contexts = new Map<string, TaskAccessContext>();
    if (tasks.length === 0) return contexts;
    const { userId, organizationId } = viewer;
    const projectIds = [...new Set(tasks.map((t) => t.projectId))];
    const [projects, memberships, taskMemberships, ownerIds, coManagers, completedIds] = await Promise.all([
      Project.findAll({ where: { id: projectIds, organizationId } }),
      ProjectMember.findAll({ where: { projectId: projectIds, userId } }),
      TaskMember.findAll({ where: { taskId: tasks.map((t) => t.id), userId }, attributes: ['taskId'] }),
      ownerUserIds(organizationId),
      coManagerPermissionsForProjects(organizationId, userId, projectIds),
      completedStatusIds(organizationId),
    ]);
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const membershipByProject = new Map(memberships.map((m) => [m.projectId, m]));
    const memberOf = new Set(taskMemberships.map((m) => m.taskId));
    const owners = new Set(ownerIds);

    for (const task of tasks) {
      const project = projectById.get(task.projectId);
      if (!project) continue;
      contexts.set(
        task.id,
        this.contextFrom(viewer, {
          task,
          project,
          projectMember: membershipByProject.get(task.projectId) ?? null,
          isTaskMember: memberOf.has(task.id),
          assignerIsOwner: task.assignedBy != null && owners.has(task.assignedBy),
          coManager: coManagers.get(task.projectId) ?? null,
          state: projectStateFrom(project, completedIds),
        }),
      );
    }
    return contexts;
  }

  private contextFrom(
    viewer: { userRole: RoleEnum; userId: number; organizationId: string },
    facts: {
      task: Task | null;
      project: Project | null;
      projectMember: ProjectMember | null;
      isTaskMember: boolean;
      assignerIsOwner: boolean;
      coManager: CoManagerPermissions | null;
      state: { completed: boolean; archived: boolean } | null;
      parentAssignee?: boolean;
    },
  ): TaskAccessContext {
    const { userRole, userId, organizationId } = viewer;
    const { task, project, projectMember, isTaskMember, assignerIsOwner, coManager, state } = facts;

    let projectRole: ProjectMemberRole | null = null;
    if (projectMember && projectMember.roleInProject) {
      projectRole = this.normalizeRole(projectMember.roleInProject);
    }
    if (!projectRole && project && project.managerId === userId) {
      projectRole = ProjectMemberRole.MANAGER;
    }

    return {
      coManager,
      parentAssignee: facts.parentAssignee === true,
      userRole,
      userId,
      organizationId,
      project,
      task,
      projectRole,
      isProjectMember: !!projectMember || (!!project && project.managerId === userId),
      isTaskMember,
      isAssignee: !!task && task.assigneeId === userId,
      assignedById: task?.assignedBy ?? null,
      assignerIsOwner,
      projectCompleted: state?.completed === true,
      projectArchived: state?.archived === true,
    };
  }

  /**
   * Resolves the set of project IDs a user may access globally (GET /tasks).
   * Returns `null` for organization-wide access, otherwise an array of project IDs.
   *
   * Extension point: when the Role & Permissions module is introduced, a permission
   * granting organization-wide task access (e.g. TASK_VIEW_ALL) can be checked here
   * and return `null` without changing the API contract.
   */
  public async resolveGlobalAccess(
    userRole: RoleEnum,
    userId: number,
    organizationId: string,
  ): Promise<string[] | null> {
    // Organization-wide access: OWNER and ADMIN see every project's tasks.
    if (userRole === RoleEnum.OWNER || userRole === RoleEnum.ADMIN) {
      return null;
    }

    if (userRole === RoleEnum.MANAGER) {
      // Projects managed by the manager: assigned as manager or holding an
      // OWNER/MANAGER project role.
      const [managedProjects, memberManagedProjects, coProjectIds] = await Promise.all([
        Project.findAll({
          where: { organizationId, managerId: userId },
          attributes: ['id'],
        }),
        ProjectMember.findAll({
          where: {
            organizationId,
            userId,
            roleInProject: { [Op.in]: [ProjectMemberRole.OWNER, ProjectMemberRole.MANAGER] },
          },
          attributes: ['projectId'],
        }),
        coManagedProjectIds(organizationId, userId),
      ]);

      const projectIds = new Set<string>();
      managedProjects.forEach((project) => projectIds.add(project.id));
      memberManagedProjects.forEach((member) => projectIds.add(member.projectId));
      coProjectIds.forEach((id) => projectIds.add(id));
      return Array.from(projectIds);
    }

    // EMPLOYEE and any other role: only projects the user is a member of.
    const memberships = await ProjectMember.findAll({
      where: { organizationId, userId },
      attributes: ['projectId'],
    });
    return memberships.map((member) => member.projectId);
  }

  /**
   * Where this person approves work, for the Approvals list: the projects in which they approve, and the organization's
   * Owners (what an Owner assigned is approved only by an Owner, or by them if they assigned it). Besides those
   * projects, whoever assigned a task approves it. Returns `null` for organization-wide authority (Owner/Admin).
   */
  public async approvalAuthority(
    userRole: RoleEnum,
    userId: number,
    organizationId: string,
  ): Promise<{ projectIds: string[]; ownerIds: number[] } | null> {
    if (userRole === RoleEnum.OWNER || userRole === RoleEnum.ADMIN) {
      return null;
    }

    const [managedProjects, memberManagedProjects, coProjectIds, ownerIds] = await Promise.all([
      Project.findAll({
        where: { organizationId, managerId: userId },
        attributes: ['id'],
      }),
      ProjectMember.findAll({
        where: {
          organizationId,
          userId,
          roleInProject: { [Op.in]: [ProjectMemberRole.OWNER, ProjectMemberRole.MANAGER] },
        },
        attributes: ['projectId'],
      }),
      coManagedProjectIds(organizationId, userId, 'canApproveWork'),
      ownerUserIds(organizationId),
    ]);

    const projectIds = new Set<string>();
    managedProjects.forEach((project) => projectIds.add(project.id));
    memberManagedProjects.forEach((member) => projectIds.add(member.projectId));
    coProjectIds.forEach((id) => projectIds.add(id));
    return { projectIds: Array.from(projectIds), ownerIds };
  }

  /**
   * The parent task's assignee may revise a subtask design that was rejected or sent back: upload a corrected version,
   * submit it, return the subtask to its contributor, or remove the design. Nothing else on the subtask is theirs.
   */
  public mayReviseSubtaskDesign(ctx: TaskAccessContext, status: string | null): boolean {
    return (
      !!ctx.task?.parentTaskId &&
      ctx.parentAssignee === true &&
      !ctx.projectCompleted &&
      !ctx.projectArchived &&
      (status === 'REJECTED' || status === 'CHANGES_REQUESTED')
    );
  }

  public canViewTask(ctx: TaskAccessContext): boolean {
    if (ctx.task?.parentTaskId) {
      return (
        this.isOrgAdmin(ctx) ||
        this.isManager(ctx) ||
        !!ctx.coManager ||
        ctx.isAssignee ||
        ctx.isTaskMember ||
        ctx.parentAssignee === true ||
        ctx.assignedById === ctx.userId ||
        // Nobody is assigned, so nobody assigned it: whoever created it may still open it.
        (ctx.task.assigneeId === null && ctx.task.createdBy === ctx.userId)
      );
    }
    return (
      this.isOrgAdmin(ctx) ||
      this.isManager(ctx) ||
      !!ctx.coManager ||
      ctx.isProjectMember ||
      ctx.isTaskMember ||
      ctx.isAssignee ||
      ctx.assignedById === ctx.userId
    );
  }

  public canCreateTask(ctx: TaskAccessContext): boolean {
    return !ctx.projectCompleted && !ctx.projectArchived && this.holdsTaskCreationRight(ctx);
  }

  /** Whether this person may add tasks to this project, leaving aside whether the project is open. */
  public holdsTaskCreationRight(ctx: TaskAccessContext): boolean {
    if (!this.holdsManagementRole(ctx)) return false;
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || this.hasCoPermission(ctx, 'canCreateTasks');
  }

  public canEditTask(ctx: TaskAccessContext): boolean {
    return this.holdsManagementRole(ctx) && this.managesTask(ctx, 'canEditTasks');
  }

  public canDeleteTask(ctx: TaskAccessContext): boolean {
    return this.holdsManagementRole(ctx) && this.managesTask(ctx, 'canEditTasks');
  }

  public canAssignTask(ctx: TaskAccessContext): boolean {
    return this.holdsManagementRole(ctx) && this.managesTask(ctx, 'canEditTasks');
  }

  public canManageMembers(ctx: TaskAccessContext): boolean {
    return this.holdsManagementRole(ctx) && this.managesTask(ctx, 'canEditTasks');
  }

  public canChangeStatus(ctx: TaskAccessContext): boolean {
    if (ctx.projectCompleted) return false;
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || !!ctx.coManager || ctx.isAssignee || ctx.projectRole === ProjectMemberRole.MEMBER;
  }

  public canUpdateProgress(ctx: TaskAccessContext): boolean {
    if (ctx.projectCompleted) return false;
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || !!ctx.coManager || ctx.isAssignee || ctx.projectRole === ProjectMemberRole.MEMBER;
  }

  public canComment(ctx: TaskAccessContext): boolean {
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || !!ctx.coManager || ctx.isAssignee || ctx.assignedById === ctx.userId || ctx.projectRole === ProjectMemberRole.MEMBER;
  }

  public canUpload(ctx: TaskAccessContext): boolean {
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || ctx.isAssignee || this.hasCoPermission(ctx, 'canSubmitWork');
  }

  public canSubmitReview(ctx: TaskAccessContext): boolean {
    if (ctx.projectCompleted) return false;
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || ctx.isAssignee || this.hasCoPermission(ctx, 'canSubmitWork');
  }

  /**
   * Whether the user may act at a given approval stage.
   * - `owner` stage: only org Owner/Admin.
   * - `manager` stage: the org Owner/Admin, the task's assigner, and the project manager
   *   (except when the Owner assigned the task, which only the Owner may approve).
   */
  public canApproveStage(ctx: TaskAccessContext, stage: 'manager' | 'owner'): boolean {
    // Nothing is decided in a closed project.
    if (ctx.projectCompleted || ctx.projectArchived) return false;
    if (stage === 'owner') {
      return this.isOrgAdmin(ctx);
    }
    if (this.isOrgAdmin(ctx) || ctx.assignedById === ctx.userId) {
      return true;
    }
    if (ctx.assignerIsOwner) return false;
    return this.isManager(ctx) || this.hasCoPermission(ctx, 'canApproveWork');
  }

  public canManageSubtasks(ctx: TaskAccessContext): boolean {
    return this.managesTask(ctx, 'canManageSubtasks');
  }

  public canAddSubtasks(ctx: TaskAccessContext): boolean {
    if (ctx.projectCompleted || ctx.projectArchived) return false;
    return this.canManageSubtasks(ctx) || ctx.isAssignee;
  }

  /**
   * Refuses new work in a closed project, giving the reason. Call it only after the person's right to add work has been
   * checked, so that someone without that right still gets "Forbidden" and learns nothing about the project.
   */
  public assertProjectTakesNewTasks(ctx: TaskAccessContext): void {
    if (ctx.projectCompleted) throw new Error(PROJECT_COMPLETED_LOCKED);
    if (ctx.projectArchived) throw new Error(PROJECT_ARCHIVED_LOCKED);
  }

  public canUpdateSubtask(ctx: TaskAccessContext): boolean {
    if (ctx.projectCompleted) return false;
    return this.canManageSubtasks(ctx) || ctx.isAssignee || ctx.projectRole === ProjectMemberRole.MEMBER;
  }

  /**
   * The rights of this person on this task. `status` is the task's own persisted status; without it the start-work right
   * is not offered (list rows do not offer Start work).
   */
  public getPermissions(
    ctx: TaskAccessContext,
    status?: { name: string; isCompleted: boolean } | null,
  ): TaskPermissions {
    return {
      canEdit: this.canEditTask(ctx),
      canDelete: this.canDeleteTask(ctx),
      canAssign: this.canAssignTask(ctx),
      canComment: this.canComment(ctx),
      canUpload: this.canUpload(ctx),
      canManageMembers: this.canManageMembers(ctx),
      canChangeStatus: this.canChangeStatus(ctx),
      canStartWork: status
        ? canOfferStartWork({
            isAssignee: ctx.isAssignee,
            currentName: status.name,
            currentCompleted: status.isCompleted,
            projectCompleted: !!ctx.projectCompleted,
            projectArchived: !!ctx.projectArchived,
          })
        : false,
      canUpdateProgress: this.canUpdateProgress(ctx),
      canAddSubtasks: this.canAddSubtasks(ctx),
    };
  }

  /**
   * Only the Owner, Admins and Managers create, edit, assign and delete tasks. Every other organization role works at
   * Employee level, even where an older record still names that person as a project's manager. Subtask delegation and
   * delegated approval have their own rules and are not affected.
   */
  private holdsManagementRole(ctx: TaskAccessContext): boolean {
    return ctx.userRole !== RoleEnum.EMPLOYEE;
  }

  /**
   * Who controls a task (its details, deadline, assignee, deletion, subtasks and design decisions):
   * the Owner always; a project manager only when the task is not assigned to them. A manager who
   * is given a task works on it like any assignee, so nobody changes the terms of their own work.
   */
  private managesTask(ctx: TaskAccessContext, permission: CoManagerPermissionKey): boolean {
    if (ctx.projectCompleted) return false;
    if (this.isOrgAdmin(ctx)) {
      return true;
    }
    return (this.isManager(ctx) || this.hasCoPermission(ctx, permission)) && !ctx.isAssignee;
  }

  /** A co-manager holds this permission on the project (the Owner and project manager hold all of them). */
  private hasCoPermission(ctx: TaskAccessContext, permission: CoManagerPermissionKey): boolean {
    return ctx.coManager?.[permission] === true;
  }

  private isOrgAdmin(ctx: TaskAccessContext): boolean {
    return ctx.userRole === RoleEnum.OWNER || ctx.userRole === RoleEnum.ADMIN;
  }

  private isManager(ctx: TaskAccessContext): boolean {
    if (this.isOrgAdmin(ctx)) {
      return true;
    }
    if (ctx.projectRole === ProjectMemberRole.OWNER || ctx.projectRole === ProjectMemberRole.MANAGER) {
      return true;
    }
    if (ctx.project && ctx.project.managerId === ctx.userId) {
      return true;
    }
    return false;
  }

  public normalizeRole(role: string): ProjectMemberRole | null {
    const normalized = role.toUpperCase() as ProjectMemberRole;
    return Object.values(ProjectMemberRole).includes(normalized) ? normalized : ProjectMemberRole.MEMBER;
  }
}
