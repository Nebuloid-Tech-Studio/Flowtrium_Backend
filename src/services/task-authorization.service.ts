import { Op } from 'sequelize';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { Task } from '../models/task.model';
import { TaskMember } from '../models/task-member.model';
import { Role as RoleEnum } from '../types';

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
        throw new Error('Project not found');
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

    return {
      userRole,
      userId,
      organizationId,
      project,
      task,
      projectRole,
      isProjectMember,
      isTaskMember,
      isAssignee,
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
      const [managedProjects, memberManagedProjects] = await Promise.all([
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
      ]);

      const projectIds = new Set<string>();
      managedProjects.forEach((project) => projectIds.add(project.id));
      memberManagedProjects.forEach((member) => projectIds.add(member.projectId));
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
   * Resolves the set of project IDs in which the user holds approval-decision
   * authority (equivalent to `canEditTask`). Returns `null` for org-wide
   * approval authority (organization OWNER/ADMIN only).
   *
   * Derivation mirrors `isManager`: projects managed by the user (`managerId`)
   * or where they hold an OWNER/MANAGER project role. Used by the Approvals
   * inbox endpoint to scope deliverables down to the ones the user is actually
   * authorized to approve/reject.
   */
  public async resolveApprovalScope(
    userRole: RoleEnum,
    userId: number,
    organizationId: string,
  ): Promise<string[] | null> {
    if (userRole === RoleEnum.OWNER || userRole === RoleEnum.ADMIN) {
      return null;
    }

    const [managedProjects, memberManagedProjects] = await Promise.all([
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
    ]);

    const projectIds = new Set<string>();
    managedProjects.forEach((project) => projectIds.add(project.id));
    memberManagedProjects.forEach((member) => projectIds.add(member.projectId));
    return Array.from(projectIds);
  }

  public canViewTask(ctx: TaskAccessContext): boolean {
    return (
      this.isOrgAdmin(ctx) ||
      this.isManager(ctx) ||
      ctx.isProjectMember ||
      ctx.isTaskMember ||
      ctx.isAssignee
    );
  }

  public canCreateTask(ctx: TaskAccessContext): boolean {
    return this.isOrgAdmin(ctx) || this.isManager(ctx);
  }

  public canEditTask(ctx: TaskAccessContext): boolean {
    return this.managesTask(ctx);
  }

  public canDeleteTask(ctx: TaskAccessContext): boolean {
    return this.managesTask(ctx);
  }

  public canAssignTask(ctx: TaskAccessContext): boolean {
    return this.managesTask(ctx);
  }

  public canManageMembers(ctx: TaskAccessContext): boolean {
    return this.managesTask(ctx);
  }

  public canChangeStatus(ctx: TaskAccessContext): boolean {
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || ctx.isAssignee || ctx.projectRole === ProjectMemberRole.MEMBER;
  }

  public canUpdateProgress(ctx: TaskAccessContext): boolean {
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || ctx.isAssignee || ctx.projectRole === ProjectMemberRole.MEMBER;
  }

  public canComment(ctx: TaskAccessContext): boolean {
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || ctx.isAssignee || ctx.projectRole === ProjectMemberRole.MEMBER;
  }

  public canUpload(ctx: TaskAccessContext): boolean {
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || ctx.isAssignee || ctx.projectRole === ProjectMemberRole.MEMBER;
  }

  public canSubmitReview(ctx: TaskAccessContext): boolean {
    return this.isOrgAdmin(ctx) || this.isManager(ctx) || ctx.isAssignee || ctx.projectRole === ProjectMemberRole.MEMBER;
  }

  /**
   * Whether the user may act at a given approval stage.
   * - `manager` stage: the project manager, plus org Owner/Admin (override).
   * - `owner` stage: only org Owner/Admin.
   * Employees can never approve.
   */
  public canApproveStage(ctx: TaskAccessContext, stage: 'manager' | 'owner'): boolean {
    if (stage === 'owner') {
      return this.isOrgAdmin(ctx);
    }
    return this.isOrgAdmin(ctx) || this.isManager(ctx);
  }

  public canManageSubtasks(ctx: TaskAccessContext): boolean {
    return this.managesTask(ctx);
  }

  public canAddSubtasks(ctx: TaskAccessContext): boolean {
    return this.canManageSubtasks(ctx) || ctx.isAssignee;
  }

  public canUpdateSubtask(ctx: TaskAccessContext): boolean {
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
   * Who controls a task (its details, deadline, assignee, deletion, subtasks and design decisions):
   * the Owner always; a project manager only when the task is not assigned to them. A manager who
   * is given a task works on it like any assignee, so nobody changes the terms of their own work.
   */
  private managesTask(ctx: TaskAccessContext): boolean {
    if (this.isOrgAdmin(ctx)) {
      return true;
    }
    return this.isManager(ctx) && !ctx.isAssignee;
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
