import { Transaction } from 'sequelize';
import sequelize from '../config/database';
import { OrganizationApprovalWorkflow } from '../models/organization-approval-workflow.model';

export async function getWorkflow(organizationId: string) {
  const workflow = await OrganizationApprovalWorkflow.findOne({
    where: { organizationId },
  });

  if (!workflow) {
    throw new Error('Workflow configuration not found');
  }

  return workflow;
}

export async function updateWorkflow(
  organizationId: string,
  currentUserId: number,
  data: {
    approvalRequiredBeforeCompletion?: boolean;
    multiLevelApproval?: boolean;
    managerApprovalRequired?: boolean;
    ownerApprovalRequired?: boolean;
    autoNotifyManager?: boolean;
    autoNotifyAdmin?: boolean;
  },
) {
  return sequelize.transaction(async (t: Transaction) => {
    const workflow = await OrganizationApprovalWorkflow.findOne({
      where: { organizationId },
      transaction: t,
    });

    if (!workflow) {
      throw new Error('Workflow configuration not found');
    }

    const vals: Record<string, unknown> = {};
    if (data.approvalRequiredBeforeCompletion !== undefined) vals.approvalRequiredBeforeCompletion = data.approvalRequiredBeforeCompletion;
    if (data.multiLevelApproval !== undefined) vals.multiLevelApproval = data.multiLevelApproval;
    if (data.managerApprovalRequired !== undefined) vals.managerApprovalRequired = data.managerApprovalRequired;
    if (data.ownerApprovalRequired !== undefined) vals.ownerApprovalRequired = data.ownerApprovalRequired;
    if (data.autoNotifyManager !== undefined) vals.autoNotifyManager = data.autoNotifyManager;
    if (data.autoNotifyAdmin !== undefined) vals.autoNotifyAdmin = data.autoNotifyAdmin;

    if (vals.ownerApprovalRequired === true) {
      vals.approvalRequiredBeforeCompletion = true;
    }

    if (vals.multiLevelApproval === true) {
      vals.managerApprovalRequired = true;
    }

    if (vals.approvalRequiredBeforeCompletion === false) {
      vals.multiLevelApproval = false;
      vals.managerApprovalRequired = false;
      vals.ownerApprovalRequired = false;
    }

    vals.updatedBy = currentUserId;

    await workflow.update(vals, { transaction: t });

    const result = await OrganizationApprovalWorkflow.findByPk(workflow.id, { transaction: t });

    return result;
  });
}
