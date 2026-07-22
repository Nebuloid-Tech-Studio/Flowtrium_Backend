import { Op, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { ProjectStatus } from '../models/project-status.model';

export async function getStatuses(
  organizationId: string,
  query: { search?: string; includeArchived?: string },
) {
  const where: any = { organizationId };

  if (query.includeArchived !== 'true') {
    where.isArchived = false;
  }

  if (query.search) {
    where[Op.or] = [
      { name: { [Op.iLike]: `%${query.search}%` } },
      { description: { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  const statuses = await ProjectStatus.findAll({
    where,
    order: [['sortOrder', 'ASC']],
  });

  return statuses;
}

export async function getStatusById(organizationId: string, id: string) {
  const status = await ProjectStatus.findOne({
    where: { id, organizationId },
  });

  if (!status) {
    throw new Error('Status not found');
  }

  return status;
}

export async function updateStatus(
  organizationId: string,
  id: string,
  currentUserId: number,
  data: {
    name?: string;
    description?: string | null;
    color?: string;
    sortOrder?: number;
    isDefault?: boolean;
    isCompleted?: boolean;
  },
) {
  return sequelize.transaction(async (t: Transaction) => {
    const status = await ProjectStatus.findOne({
      where: { id, organizationId },
      transaction: t,
    });

    if (!status) {
      throw new Error('Status not found');
    }

    if (data.name && data.name !== status.name) {
      const existing = await ProjectStatus.findOne({
        where: { name: data.name, organizationId, id: { [Op.ne]: id } },
        transaction: t,
      });
      if (existing) {
        throw new Error('Status name already exists');
      }
    }

    if (data.isDefault) {
      await ProjectStatus.update(
        { isDefault: false },
        { where: { organizationId, isDefault: true, id: { [Op.ne]: id } }, transaction: t },
      );
    }

    const updateData: Record<string, unknown> = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.color !== undefined) updateData.color = data.color;
    if (data.sortOrder !== undefined) updateData.sortOrder = data.sortOrder;
    if (data.isDefault !== undefined) updateData.isDefault = data.isDefault;
    if (data.isCompleted !== undefined) updateData.isCompleted = data.isCompleted;
    updateData.updatedBy = currentUserId;

    await status.update(updateData, { transaction: t });

    const result = await ProjectStatus.findByPk(id, { transaction: t });

    return result;
  });
}

export async function reorderStatuses(
  organizationId: string,
  statuses: Array<{ id: string; sortOrder: number }>,
) {
  return sequelize.transaction(async (t: Transaction) => {
    const ids = statuses.map((s) => s.id);

    const existing = await ProjectStatus.findAll({
      where: { id: ids, organizationId },
      transaction: t,
    });

    if (existing.length !== ids.length) {
      throw new Error('Some statuses not found in your organization');
    }

    for (const item of statuses) {
      await ProjectStatus.update(
        { sortOrder: item.sortOrder },
        { where: { id: item.id, organizationId }, transaction: t },
      );
    }
  });
}

export async function getStatusOptions(organizationId: string) {
  const statuses = await ProjectStatus.findAll({
    where: { organizationId, isArchived: false },
    attributes: ['id', 'name', 'color', 'isCompleted'],
    order: [['sortOrder', 'ASC']],
  });

  return statuses;
}
