import sequelize from '../config/database';
import { User } from '../models/user.model';
import { Permission } from '../models/permission.model';
import { UserPermissionOverride } from '../models/permission-override.model';
import { getRolePermissions } from './role.service';
import { AccessLevel } from '../types';

export async function getUserPermissions(organizationId: string, userId: number) {
  const user = await User.findOne({ where: { id: userId, organizationId } });
  if (!user) throw new Error('User not found');
  const [defaults, overrides] = await Promise.all([
    getRolePermissions(user.roleId, organizationId),
    UserPermissionOverride.findAll({ where: { organizationId, userId } }),
  ]);
  const overrideMap = new Map(overrides.map((entry) => [entry.permissionId, entry.accessLevel]));
  return {
    user: { id: user.id, name: user.name, roleId: user.roleId },
    role: defaults.role,
    permissions: defaults.permissions.map((permission) => ({
      ...permission,
      roleAccessLevel: permission.accessLevel,
      overrideAccessLevel: overrideMap.get(permission.permissionId) ?? null,
      accessLevel: overrideMap.get(permission.permissionId) ?? permission.accessLevel,
    })),
  };
}

export async function updateUserPermissions(
  organizationId: string,
  userId: number,
  roleId: number,
  permissions: { permissionId: number; accessLevel: AccessLevel | null }[],
) {
  await sequelize.transaction(async (transaction) => {
    const user = await User.findOne({ where: { id: userId, organizationId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!user) throw new Error('User not found');
    if (user.roleId !== roleId) throw new Error('User role changed. Reopen permissions and try again.');
    const validIds = new Set((await Permission.findAll({ attributes: ['id'], transaction })).map((p) => p.id));
    if (permissions.some((p) => !validIds.has(p.permissionId))) throw new Error('Invalid permission IDs');
    const inheritIds = permissions.filter((p) => p.accessLevel === null).map((p) => p.permissionId);
    if (inheritIds.length) {
      await UserPermissionOverride.destroy({ where: { organizationId, userId, permissionId: inheritIds }, transaction });
    }
    const changes = permissions.filter((p) => p.accessLevel !== null);
    if (changes.length) {
      await UserPermissionOverride.bulkCreate(
        changes.map((p) => ({ ...p, organizationId, userId })),
        { updateOnDuplicate: ['accessLevel', 'updatedAt'], transaction },
      );
    }
  });
}
