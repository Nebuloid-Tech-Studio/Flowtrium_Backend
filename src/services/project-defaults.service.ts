import { Transaction } from 'sequelize';
import sequelize from '../config/database';
import { OrganizationProjectDefault } from '../models/organization-project-default.model';
import { OrganizationApprovalWorkflow } from '../models/organization-approval-workflow.model';
import { OrganizationWorkingSchedule } from '../models/organization-working-schedule.model';
import { ProjectStatus } from '../models/project-status.model';
import { User } from '../models/user.model';
import { Department } from '../models/department.model';

export async function getDefaults(organizationId: string) {
  const defaults = await OrganizationProjectDefault.findOne({
    where: { organizationId },
    include: [
      {
        model: User,
        as: 'defaultProjectManager',
        attributes: ['id', 'firstName', 'lastName', 'email', 'avatar'],
      },
      {
        model: Department,
        as: 'defaultDepartment',
        attributes: ['id', 'name', 'code'],
      },
    ],
  });

  if (!defaults) {
    throw new Error('Project defaults not found');
  }

  return {
    id: defaults.id,
    defaultPriority: defaults.defaultPriority,
    defaultProjectManager: defaults.defaultProjectManager
      ? {
          id: defaults.defaultProjectManager.id,
          firstName: defaults.defaultProjectManager.firstName,
          lastName: defaults.defaultProjectManager.lastName,
          email: defaults.defaultProjectManager.email,
          avatar: defaults.defaultProjectManager.avatar,
        }
      : null,
    defaultDepartment: defaults.defaultDepartment
      ? {
          id: defaults.defaultDepartment.id,
          name: defaults.defaultDepartment.name,
          code: defaults.defaultDepartment.code,
        }
      : null,
    defaultVisibility: defaults.defaultVisibility,
    allowMemberInvite: defaults.allowMemberInvite,
    allowFileSharing: defaults.allowFileSharing,
    autoAssignProjectManager: defaults.autoAssignProjectManager,
    inheritApprovalWorkflow: defaults.inheritApprovalWorkflow,
    inheritWorkingSchedule: defaults.inheritWorkingSchedule,
    inheritProjectStatuses: defaults.inheritProjectStatuses,
  };
}

export async function updateDefaults(
  organizationId: string,
  currentUserId: number,
  data: {
    defaultPriority?: string;
    defaultProjectManagerId?: number | null;
    defaultDepartmentId?: number | null;
    defaultVisibility?: string;
    allowMemberInvite?: boolean;
    allowFileSharing?: boolean;
    autoAssignProjectManager?: boolean;
    inheritApprovalWorkflow?: boolean;
    inheritWorkingSchedule?: boolean;
    inheritProjectStatuses?: boolean;
  },
) {
  return sequelize.transaction(async (t: Transaction) => {
    const defaults = await OrganizationProjectDefault.findOne({
      where: { organizationId },
      transaction: t,
    });

    if (!defaults) {
      throw new Error('Project defaults not found');
    }

    const vals: Record<string, unknown> = {};
    if (data.defaultPriority !== undefined) vals.defaultPriority = data.defaultPriority;
    if (data.defaultProjectManagerId !== undefined) vals.defaultProjectManagerId = data.defaultProjectManagerId;
    if (data.defaultDepartmentId !== undefined) vals.defaultDepartmentId = data.defaultDepartmentId;
    if (data.defaultVisibility !== undefined) vals.defaultVisibility = data.defaultVisibility;
    if (data.allowMemberInvite !== undefined) vals.allowMemberInvite = data.allowMemberInvite;
    if (data.allowFileSharing !== undefined) vals.allowFileSharing = data.allowFileSharing;
    if (data.autoAssignProjectManager !== undefined) vals.autoAssignProjectManager = data.autoAssignProjectManager;
    if (data.inheritApprovalWorkflow !== undefined) vals.inheritApprovalWorkflow = data.inheritApprovalWorkflow;
    if (data.inheritWorkingSchedule !== undefined) vals.inheritWorkingSchedule = data.inheritWorkingSchedule;
    if (data.inheritProjectStatuses !== undefined) vals.inheritProjectStatuses = data.inheritProjectStatuses;

    vals.updatedBy = currentUserId;

    await defaults.update(vals, { transaction: t });

    const result = await OrganizationProjectDefault.findByPk(defaults.id, {
      transaction: t,
      include: [
        {
          model: User,
          as: 'defaultProjectManager',
          attributes: ['id', 'firstName', 'lastName', 'email', 'avatar'],
        },
        {
          model: Department,
          as: 'defaultDepartment',
          attributes: ['id', 'name', 'code'],
        },
      ],
    });

    if (!result) {
      throw new Error('Project defaults not found');
    }

    return {
      id: result.id,
      defaultPriority: result.defaultPriority,
      defaultProjectManager: result.defaultProjectManager
        ? {
            id: result.defaultProjectManager.id,
            firstName: result.defaultProjectManager.firstName,
            lastName: result.defaultProjectManager.lastName,
            email: result.defaultProjectManager.email,
            avatar: result.defaultProjectManager.avatar,
          }
        : null,
      defaultDepartment: result.defaultDepartment
        ? {
            id: result.defaultDepartment.id,
            name: result.defaultDepartment.name,
            code: result.defaultDepartment.code,
          }
        : null,
      defaultVisibility: result.defaultVisibility,
      allowMemberInvite: result.allowMemberInvite,
      allowFileSharing: result.allowFileSharing,
      autoAssignProjectManager: result.autoAssignProjectManager,
      inheritApprovalWorkflow: result.inheritApprovalWorkflow,
      inheritWorkingSchedule: result.inheritWorkingSchedule,
      inheritProjectStatuses: result.inheritProjectStatuses,
    };
  });
}

export async function getProjectCreationDefaults(organizationId: string) {
  const defaults = await OrganizationProjectDefault.findOne({
    where: { organizationId },
    include: [
      {
        model: User,
        as: 'defaultProjectManager',
        attributes: ['id', 'firstName', 'lastName', 'email', 'avatar'],
      },
      {
        model: Department,
        as: 'defaultDepartment',
        attributes: ['id', 'name', 'code'],
      },
    ],
  });

  if (!defaults) {
    throw new Error('Project defaults not found');
  }

  let approvalWorkflow = null;
  let workingSchedule = null;
  let projectStatuses = null;

  if (defaults.inheritApprovalWorkflow) {
    approvalWorkflow = await OrganizationApprovalWorkflow.findOne({
      where: { organizationId },
    });
  }

  if (defaults.inheritWorkingSchedule) {
    workingSchedule = await OrganizationWorkingSchedule.findOne({
      where: { organizationId },
    });
  }

  if (defaults.inheritProjectStatuses) {
    projectStatuses = await ProjectStatus.findAll({
      where: { organizationId },
      order: [['sortOrder', 'ASC']],
    });
  }

  return {
    priority: defaults.defaultPriority,
    projectManager: defaults.defaultProjectManager
      ? {
          id: defaults.defaultProjectManager.id,
          firstName: defaults.defaultProjectManager.firstName,
          lastName: defaults.defaultProjectManager.lastName,
          email: defaults.defaultProjectManager.email,
          avatar: defaults.defaultProjectManager.avatar,
        }
      : null,
    department: defaults.defaultDepartment
      ? {
          id: defaults.defaultDepartment.id,
          name: defaults.defaultDepartment.name,
          code: defaults.defaultDepartment.code,
        }
      : null,
    visibility: defaults.defaultVisibility,
    approvalWorkflow,
    workingSchedule,
    projectStatuses,
    autoAssignProjectManager: defaults.autoAssignProjectManager,
    allowMemberInvite: defaults.allowMemberInvite,
    allowFileSharing: defaults.allowFileSharing,
  };
}
