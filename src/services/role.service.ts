import { Op } from 'sequelize';
import sequelize from '../config/database';
import { Role } from '../models/role.model';
import { RolePermission } from '../models/role-permission.model';
import { Permission } from '../models/permission.model';
import { Module } from '../models/module.model';
import { AccessLevel } from '../types';

interface CreateRoleInput {
  name: string;
  description?: string;
}

interface UpdatePermissionInput {
  permissionId: number;
  accessLevel: AccessLevel;
}

export async function getRoles(): Promise<Role[]> {
  return Role.findAll({
    order: [['name', 'ASC']],
  });
}

export async function getRoleById(id: number): Promise<Role> {
  const role = await Role.findByPk(id);
  if (!role) {
    throw new Error('Role not found');
  }
  return role;
}

export async function getRolePermissions(roleId: number) {
  const role = await Role.findByPk(roleId);
  if (!role) {
    throw new Error('Role not found');
  }

  const rolePermissions = await RolePermission.findAll({
    where: { roleId },
    include: [
      {
        model: Permission,
        include: [{ model: Module }],
      },
    ],
  });

  return {
    role,
    permissions: rolePermissions.map((rp) => ({
      id: rp.id,
      permissionId: rp.permissionId,
      permissionKey: rp.permission.key,
      permissionDisplayName: rp.permission.displayName,
      moduleId: rp.permission.module.id,
      moduleKey: rp.permission.module.key,
      moduleDisplayName: rp.permission.module.displayName,
      accessLevel: rp.accessLevel,
    })),
  };
}

export async function createRole(data: CreateRoleInput, organizationId: string | null): Promise<Role> {
  return Role.create({
    name: data.name,
    description: data.description || null,
    isSystem: false,
    organizationId,
  });
}

export async function updateRolePermissions(
  roleId: number,
  permissions: UpdatePermissionInput[],
): Promise<void> {
  const role = await Role.findByPk(roleId);
  if (!role) {
    throw new Error('Role not found');
  }

  if (role.isSystem) {
    throw new Error('Cannot modify permissions of a system role');
  }

  const validPermissionIds = (await Permission.findAll({ attributes: ['id'] })).map((p) => p.id);
  const incomingIds = permissions.map((p) => p.permissionId);
  const invalidIds = incomingIds.filter((id) => !validPermissionIds.includes(id));

  if (invalidIds.length > 0) {
    throw new Error(`Invalid permission IDs: ${invalidIds.join(', ')}`);
  }

  const transaction = await sequelize.transaction();

  try {
    await RolePermission.destroy({
      where: { roleId },
      transaction,
    });

    if (permissions.length > 0) {
      const records = permissions
        .filter((p) => p.accessLevel !== AccessLevel.NONE)
        .map((p) => ({
          roleId,
          permissionId: p.permissionId,
          accessLevel: p.accessLevel,
        }));

      if (records.length > 0) {
        await RolePermission.bulkCreate(records, { transaction });
      }
    }

    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function deleteRole(id: number): Promise<void> {
  const role = await Role.findByPk(id);
  if (!role) {
    throw new Error('Role not found');
  }

  if (role.isSystem) {
    throw new Error('Cannot delete a system role');
  }

  const transaction = await sequelize.transaction();

  try {
    await RolePermission.destroy({ where: { roleId: id }, transaction });
    await Role.destroy({ where: { id }, transaction });
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function getAllPermissionsGrouped(): Promise<Module[]> {
  return Module.findAll({
    include: [{ model: Permission }],
    order: [['sortOrder', 'ASC']],
  });
}
