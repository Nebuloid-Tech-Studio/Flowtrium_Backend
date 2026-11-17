import sequelize from '../config/database';
import { Role } from '../models/role.model';
import { RolePermission } from '../models/role-permission.model';
import { Permission } from '../models/permission.model';
import { Module } from '../models/module.model';
import { User } from '../models/user.model';
import { Invitation } from '../models/invitation.model';
import { Op } from 'sequelize';
import { AccessLevel } from '../types';
import { OrganizationRolePermission } from '../models/permission-override.model';
import { getRoleAccess } from './effective-permissions.service';

interface CreateRoleInput {
  name: string;
  description?: string;
}

interface UpdatePermissionInput {
  permissionId: number;
  accessLevel: AccessLevel;
}

// The backend grants access by role name, so custom roles may not reuse a built-in one.
const RESERVED_ROLE_NAMES = ['superadmin', 'owner', 'manager', 'employee', 'freelancer', 'admin'];

/**
 * A role this organization may look at: its own custom roles, plus the shared system roles
 * (never Super Admin). Other organizations' roles are reported as not found.
 */
async function findViewableRole(id: number, organizationId: string): Promise<Role> {
  const role = await Role.findByPk(id);
  const isOwn = role?.organizationId === organizationId;
  const isSharedSystem = !!role && role.isSystem && role.organizationId === null && role.name !== 'SuperAdmin';
  if (!role || (!isOwn && !isSharedSystem)) {
    throw new Error('Role not found');
  }
  return role;
}

// The shared built-in roles every organization uses, in order of rank.
const BUILT_IN_ORDER = ['Owner', 'Manager', 'Employee', 'Freelancer'];
// Copies of the built-in roles that older versions created inside each organization.
const LEGACY_COPY_NAMES = ['owner', 'manager', 'employee', 'admin', 'superadmin', 'freelancer'];

/**
 * Shared built-in roles followed by the organization's custom roles. Permission edits
 * are scoped to the workspace through OrganizationRolePermission.
 */
export async function getRoles(organizationId: string): Promise<Role[]> {
  const roles = await Role.findAll({
    where: {
      [Op.or]: [
        { isSystem: true, organizationId: null, name: { [Op.in]: BUILT_IN_ORDER } },
        { organizationId },
      ],
    },
  });
  const builtIn = roles
    .filter((r) => r.isSystem && r.organizationId === null)
    .sort((a, b) => BUILT_IN_ORDER.indexOf(a.name) - BUILT_IN_ORDER.indexOf(b.name));
  const custom = roles
    .filter((r) => r.organizationId === organizationId && !LEGACY_COPY_NAMES.includes(r.name.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...builtIn, ...custom];
}

export async function getRoleById(id: number, organizationId: string): Promise<Role> {
  return findViewableRole(id, organizationId);
}

export async function getRolePermissions(roleId: number, organizationId: string) {
  const role = await findViewableRole(roleId, organizationId);

  const modules = await Module.findAll({
    include: [{ model: Permission }],
    order: [['sortOrder', 'ASC']],
  });

  const accessMap = await getRoleAccess(roleId, organizationId);

  return {
    role,
    permissions: modules.flatMap((mod) =>
      (mod.permissions ?? []).map((perm) => ({
        permissionId: perm.id,
        permissionKey: perm.key,
        permissionDisplayName: perm.displayName,
        moduleId: mod.id,
        moduleKey: mod.key,
        moduleDisplayName: mod.displayName,
        accessLevel: accessMap.get(perm.id) ?? AccessLevel.NONE,
      }))
    ),
  };
}

export async function createRole(data: CreateRoleInput, organizationId: string): Promise<Role> {
  const name = data.name.trim();

  if (RESERVED_ROLE_NAMES.includes(name.toLowerCase().replace(/[\s_-]+/g, ''))) {
    throw new Error('This role name is reserved');
  }

  const duplicate = await Role.findOne({
    where: sequelize.and(
      { organizationId },
      sequelize.where(sequelize.fn('LOWER', sequelize.col('name')), name.toLowerCase()),
    ),
  });
  if (duplicate) {
    throw new Error('A role with this name already exists');
  }

  return Role.create({
    name,
    description: data.description || null,
    isSystem: false,
    organizationId,
  });
}

export async function updateRolePermissions(
  roleId: number,
  organizationId: string,
  permissions: UpdatePermissionInput[],
): Promise<void> {
  await findViewableRole(roleId, organizationId);

  const validPermissionIds = (await Permission.findAll({ attributes: ['id'] })).map((p) => p.id);
  const incomingIds = permissions.map((p) => p.permissionId);
  const invalidIds = incomingIds.filter((id) => !validPermissionIds.includes(id));

  if (invalidIds.length > 0) {
    throw new Error(`Invalid permission IDs: ${invalidIds.join(', ')}`);
  }

  // Each workspace stores its own overlay, including explicit NONE values.
  // Composite keys make partial module updates atomic and safe to retry.
  await sequelize.transaction(async (transaction) => {
    await OrganizationRolePermission.bulkCreate(
      permissions.map((permission) => ({ ...permission, roleId, organizationId })),
      { updateOnDuplicate: ['accessLevel', 'updatedAt'], transaction },
    );
  });
}

export async function deleteRole(id: number, organizationId: string): Promise<void> {
  const role = await findViewableRole(id, organizationId);

  if (role.isSystem) {
    throw new Error('Cannot delete a system role');
  }

  const usersWithRole = await User.count({ where: { roleId: id } });
  if (usersWithRole > 0) {
    throw new Error('This role is still assigned to users');
  }

  const pendingInvitations = await Invitation.count({ where: { roleId: id, status: 'PENDING' } });
  if (pendingInvitations > 0) {
    throw new Error('This role has pending invitations. Cancel them first.');
  }

  const transaction = await sequelize.transaction();

  try {
    // Finished invitations (accepted or cancelled) are only history and would block the delete.
    await Invitation.destroy({ where: { roleId: id }, transaction });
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
