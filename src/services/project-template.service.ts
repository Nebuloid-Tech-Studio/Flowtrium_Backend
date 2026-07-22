import { Op } from 'sequelize';
import sequelize from '../config/database';
import { ProjectTemplate } from '../models/project-template.model';
import { ProjectTemplateTask } from '../models/project-template-task.model';
import { Department } from '../models/department.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { Transaction } from 'sequelize';

const TEMPLATE_INCLUDE = [
  {
    model: Department,
    as: 'defaultDepartment',
    attributes: ['id', 'name'],
  },
  {
    model: User,
    as: 'creator',
    attributes: ['id', 'name'],
  },
  {
    model: User,
    as: 'updater',
    attributes: ['id', 'name'],
  },
];

const TASK_INCLUDE = [
  {
    model: Role,
    as: 'defaultRole',
    attributes: ['id', 'name'],
  },
];

export async function getTemplates(
  organizationId: string,
  query: { page?: number; limit?: number; search?: string; category?: string; status?: string },
) {
  const page = query.page || 1;
  const limit = query.limit || 20;
  const offset = (page - 1) * limit;

  const where: any = { organizationId };

  if (query.search) {
    where[Op.or] = [
      { name: { [Op.iLike]: `%${query.search}%` } },
      { description: { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  if (query.category) {
    where.category = query.category;
  }

  if (query.status) {
    where.defaultStatus = query.status;
  }

  const { rows, count } = await ProjectTemplate.findAndCountAll({
    where,
    include: TEMPLATE_INCLUDE,
    limit,
    offset,
    order: [['name', 'ASC']],
  });

  // Compute task counts in batch
  const templateIds = rows.map((t) => t.id);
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

  const templates = rows.map((t) => {
    const json = t.toJSON();
    return {
      ...json,
      taskCount: taskCountMap[t.id] || 0,
    };
  });

  return {
    data: templates,
    meta: {
      page,
      limit,
      total: count,
      totalPages: Math.ceil(count / limit),
    },
  };
}

export async function getTemplateById(organizationId: string, id: string) {
  const template = await ProjectTemplate.findOne({
    where: { id, organizationId },
    include: [
      ...TEMPLATE_INCLUDE,
      {
        model: ProjectTemplateTask,
        as: 'tasks',
        include: TASK_INCLUDE,
        order: [['sortOrder', 'ASC']],
      },
    ],
  });

  if (!template) {
    throw new Error('Template not found');
  }

  return template;
}

export async function createTemplate(
  organizationId: string,
  currentUserId: number,
  data: {
    name: string;
    description?: string;
    category: string;
    defaultDepartmentId?: number | null;
    defaultStatus: string;
    tasks?: Array<{
      taskName: string;
      description?: string;
      priority: string;
      defaultRoleId?: number | null;
      sortOrder?: number;
    }>;
  },
) {
  return sequelize.transaction(async (t: Transaction) => {
    // Validate unique name
    const existing = await ProjectTemplate.findOne({
      where: { name: data.name, organizationId },
      transaction: t,
    });
    if (existing) {
      throw new Error('Template with this name already exists in your organization');
    }

    // Validate department belongs to organization
    if (data.defaultDepartmentId) {
      const dept = await Department.findOne({
        where: { id: data.defaultDepartmentId, organizationId },
        transaction: t,
      });
      if (!dept) {
        throw new Error('Department not found in your organization');
      }
    }

    // Validate roles belong to organization
    const roleIds = (data.tasks || [])
      .map((task) => task.defaultRoleId)
      .filter((id): id is number => id != null);

    if (roleIds.length > 0) {
      const roles = await Role.findAll({
        where: { id: roleIds, organizationId },
        transaction: t,
      });
      if (roles.length !== roleIds.length) {
        throw new Error('Some roles not found in your organization');
      }
    }

    // Create template
    const template = await ProjectTemplate.create(
      {
        name: data.name,
        description: data.description || null,
        category: data.category,
        defaultDepartmentId: data.defaultDepartmentId || null,
        defaultStatus: data.defaultStatus,
        organizationId,
        createdBy: currentUserId,
      },
      { transaction: t },
    );

    // Create tasks
    const tasks = (data.tasks || []).map((task, index) => ({
      templateId: template.id,
      taskName: task.taskName,
      description: task.description || null,
      priority: task.priority,
      defaultRoleId: task.defaultRoleId || null,
      sortOrder: task.sortOrder ?? index,
    }));

    if (tasks.length > 0) {
      await ProjectTemplateTask.bulkCreate(tasks, { transaction: t });
    }

    // Fetch created template with associations
    const result = await ProjectTemplate.findByPk(template.id, {
      include: [
        ...TEMPLATE_INCLUDE,
        {
          model: ProjectTemplateTask,
          as: 'tasks',
          include: TASK_INCLUDE,
          order: [['sortOrder', 'ASC']],
        },
      ],
      transaction: t,
    });

    return result;
  });
}

export async function updateTemplate(
  organizationId: string,
  id: string,
  currentUserId: number,
  data: {
    name?: string;
    description?: string | null;
    category?: string;
    defaultDepartmentId?: number | null;
    defaultStatus?: string;
    tasks?: Array<{
      taskName: string;
      description?: string;
      priority: string;
      defaultRoleId?: number | null;
      sortOrder?: number;
    }>;
  },
) {
  return sequelize.transaction(async (t: Transaction) => {
    const template = await ProjectTemplate.findOne({
      where: { id, organizationId },
      transaction: t,
    });

    if (!template) {
      throw new Error('Template not found');
    }

    // Validate unique name
    if (data.name && data.name !== template.name) {
      const existing = await ProjectTemplate.findOne({
        where: { name: data.name, organizationId, id: { [Op.ne]: id } },
        transaction: t,
      });
      if (existing) {
        throw new Error('Template with this name already exists in your organization');
      }
    }

    // Validate department belongs to organization
    if (data.defaultDepartmentId !== undefined && data.defaultDepartmentId !== null) {
      const dept = await Department.findOne({
        where: { id: data.defaultDepartmentId, organizationId },
        transaction: t,
      });
      if (!dept) {
        throw new Error('Department not found in your organization');
      }
    }

    // Validate roles belong to organization
    const roleIds = (data.tasks || [])
      .map((task) => task.defaultRoleId)
      .filter((rId): rId is number => rId != null);

    if (roleIds.length > 0) {
      const roles = await Role.findAll({
        where: { id: roleIds, organizationId },
        transaction: t,
      });
      if (roles.length !== roleIds.length) {
        throw new Error('Some roles not found in your organization');
      }
    }

    // Update template fields
    const updateData: Record<string, unknown> = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.category !== undefined) updateData.category = data.category;
    if (data.defaultDepartmentId !== undefined) updateData.defaultDepartmentId = data.defaultDepartmentId;
    if (data.defaultStatus !== undefined) updateData.defaultStatus = data.defaultStatus;
    updateData.updatedBy = currentUserId;

    await template.update(updateData, { transaction: t });

    // Replace tasks if provided
    if (data.tasks !== undefined) {
      await ProjectTemplateTask.destroy({
        where: { templateId: id },
        transaction: t,
      });

      const newTasks = data.tasks.map((task, index) => ({
        templateId: id,
        taskName: task.taskName,
        description: task.description || null,
        priority: task.priority,
        defaultRoleId: task.defaultRoleId || null,
        sortOrder: task.sortOrder ?? index,
      }));

      if (newTasks.length > 0) {
        await ProjectTemplateTask.bulkCreate(newTasks, { transaction: t });
      }
    }

    // Fetch updated template with associations
    const result = await ProjectTemplate.findByPk(id, {
      include: [
        ...TEMPLATE_INCLUDE,
        {
          model: ProjectTemplateTask,
          as: 'tasks',
          include: TASK_INCLUDE,
          order: [['sortOrder', 'ASC']],
        },
      ],
      transaction: t,
    });

    return result;
  });
}

export async function deleteTemplate(organizationId: string, id: string) {
  const template = await ProjectTemplate.findOne({
    where: { id, organizationId },
  });

  if (!template) {
    throw new Error('Template not found');
  }

  await template.destroy();
}

export async function getTemplateOptions(organizationId: string) {
  const templates = await ProjectTemplate.findAll({
    where: { organizationId },
    attributes: ['id', 'name'],
    order: [['name', 'ASC']],
  });

  return templates;
}
