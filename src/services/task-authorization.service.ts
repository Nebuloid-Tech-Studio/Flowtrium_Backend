import { Op } from 'sequelize';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { Task } from '../models/task.model';
import { TaskMember } from '../models/task-member.model';
import { User } from '../models/user.model';
import { Role as RoleModel } from '../models/role.model';
import { Role as RoleEnum } from '../types';
import { projectStateOf } from './project-state';
import { PROJECT_ARCHIVED_LOCKED, PROJECT_COMPLETED_LOCKED } from './task-status-rules';
import {
  coManagedProjectIds,
  coManagerPermissionsFor,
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
}

export interface TaskPermissions {
  canEdit: boolean;
  canDelete: boolean;
  canAssign: boolean;
  canComment: boolean;
  canUpload: boolean;
  canManageMembers: boolean;
  canChangeStatus: boolean;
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

    let projectRole: ProjectMemberRole | null = null;
    if (projectMember && projectMember.roleInProject) {
      projectRole = this.normalizeRole(projectMember.roleInProject);
    }
    if (!projectRole && project && project.managerId === userId) {
      projectRole = ProjectMemberRole.MANAGER;
    }

    const isProjectMember = !!projectMember || (!!project && project.managerId === userId);
    const isAssignee = !!task && task.assigneeId === userId;
    const isTaskMember = !!taskId
      ? !!(await TaskMember.findOne({ where: { taskId, userId } }))
      : false;
    const assignedById = task?.assignedBy ?? null;
    const assignerIsOwner = assignedById !== null && (await isOwnerUser(organizationId, assignedById));
    const coManager = resolvedProjectId
      ? await coManagerPermissionsFor(organizationId, resolvedProjectId, userId)
      : null;

    const state = project ? await projectStateOf(organizationId, project) : null;

    return {
      coManager,
      userRole,
      userId,
      organizationId,
      project,
      task,
      projectRole,
      isProjectMember,
      isTaskMember,
      isAssignee,
      assignedById,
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
   * The tasks whose submitted work this user may approve or reject, as a Sequelize where clause
   * for the Approvals inbox. Returns `null` for organization-wide approval authority (Owner/Admin).
   *
   * Approvers for a task: its assigner; the project manager, unless the Owner assigned it; the Owner.
   * A task without a recorded assigner falls back to the project manager and the Owner.
   */
  public async approvalTaskScope(
    userRole: RoleEnum,
    userId: number,
    organizationId: string,
  ): Promise<Record<string | symbol, unknown> | null> {
    if (userRole === RoleEnum.OWNER || userRole === RoleEnum.ADMIN) {
      return null;
    }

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
      coManagedProjectIds(organizationId, userId, 'canApproveWork'),
    ]);

    const projectIds = new Set<string>();
    managedProjects.forEach((project) => projectIds.add(project.id));
    memberManagedProjects.forEach((member) => projectIds.add(member.projectId));
    coProjectIds.forEach((id) => projectIds.add(id));

    const clauses: Record<string | symbol, unknown>[] = [{ assignedBy: userId }];
    if (projectIds.size > 0) {
      const ownerIds = await ownerUserIds(organizationId);
      clauses.push({
        projectId: { [Op.in]: Array.from(projectIds) },
        [Op.or]: [
          { assignedBy: null },
          { assignedBy: userId },
          ...(ownerIds.length > 0 ? [{ assignedBy: { [Op.notIn]: ownerIds } }] : []),
        ],
      });
    } else {
      // Someone who approves nothing sees their own submitted work as well.
      clauses.push({ assigneeId: userId });
    }
    return { [Op.or]: clauses };
  }

  public canViewTask(ctx: TaskAccessContext): boolean {
    if (ctx.task?.parentTaskId) {
      return (
        this.isOrgAdmin(ctx) ||
        this.isManager(ctx) ||
        !!ctx.coManager ||
        ctx.isAssignee ||
        ctx.isTaskMember ||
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
    if (ctx.projectCompleted) return false;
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

  public getPermissions(ctx: TaskAccessContext): TaskPermissions {
    return {
      canEdit: this.canEditTask(ctx),
      canDelete: this.canDeleteTask(ctx),
      canAssign: this.canAssignTask(ctx),
      canComment: this.canComment(ctx),
      canUpload: this.canUpload(ctx),
      canManageMembers: this.canManageMembers(ctx),
      canChangeStatus: this.canChangeStatus(ctx),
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
