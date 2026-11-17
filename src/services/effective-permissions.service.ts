import { RolePermission } from '../models/role-permission.model';
import { OrganizationRolePermission, UserPermissionOverride } from '../models/permission-override.model';
import { Permission } from '../models/permission.model';
import { User } from '../models/user.model';
import { AccessLevel } from '../types';

export async function getRoleAccess(roleId: number, organizationId: string) {
  const [base, overrides] = await Promise.all([
    RolePermission.findAll({ where: { roleId } }),
    OrganizationRolePermission.findAll({ where: { roleId, organizationId } }),
  ]);
  return new Map<number, AccessLevel>([...base, ...overrides].map((entry) => [entry.permissionId, entry.accessLevel]));
}

export async function getEffectivePermissions(userId: number, organizationId: string) {
  const user = await User.findOne({ where: { id: userId, organizationId }, attributes: ['id', 'roleId'] });
  if (!user) return new Map<string, AccessLevel>();
  const [access, overrides, permissions] = await Promise.all([
    getRoleAccess(user.roleId, organizationId),
    UserPermissionOverride.findAll({ where: { userId, organizationId } }),
    Permission.findAll({ attributes: ['id', 'key'] }),
  ]);
  for (const entry of overrides) access.set(entry.permissionId, entry.accessLevel);
  return new Map(permissions.map((permission) => [permission.key, access.get(permission.id) ?? AccessLevel.NONE]));
}

/** Explicit changes also govern older workflows whose access is checked by record ownership. */
export async function getPermissionOverrides(userId: number, organizationId: string) {
  const user = await User.findOne({ where: { id: userId, organizationId }, attributes: ['id', 'roleId'] });
  if (!user) return new Map<string, AccessLevel>();
  const [roleOverrides, userOverrides, permissions] = await Promise.all([
    OrganizationRolePermission.findAll({ where: { roleId: user.roleId, organizationId } }),
    UserPermissionOverride.findAll({ where: { userId, organizationId } }),
    Permission.findAll({ attributes: ['id', 'key'] }),
  ]);
  const keys = new Map(permissions.map((p) => [p.id, p.key]));
  return new Map([...roleOverrides, ...userOverrides].map((entry) => [keys.get(entry.permissionId)!, entry.accessLevel]));
}
