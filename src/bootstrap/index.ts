import { Module } from '../models/module.model';
import { Permission } from '../models/permission.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import bcrypt from 'bcryptjs';
import { OrganizationSetting } from '../models/organization.model';
import { RolePermission } from '../models/role-permission.model';
import { AccessLevel } from '../types';
import { MODULES, PERMISSIONS, SYSTEM_ROLES, ROLE_PERMISSIONS } from './data';

export const PLATFORM_ORG_NAME = 'Flowtrium Platform';

export async function bootstrapData(): Promise<void> {
  for (const mod of MODULES) {
    await Module.findOrCreate({
      where: { key: mod.key },
      defaults: { key: mod.key, displayName: mod.displayName, sortOrder: mod.sortOrder },
    });
  }

  const moduleByKey = new Map<string, number>();
  const allModules = await Module.findAll({ attributes: ['id', 'key'] });
  for (const m of allModules) {
    moduleByKey.set(m.key, m.id);
  }

  for (const perm of PERMISSIONS) {
    const moduleId = moduleByKey.get(perm.moduleKey);
    if (!moduleId) {
      console.warn(`Bootstrap: Module '${perm.moduleKey}' not found for permission '${perm.key}'`);
      continue;
    }
    await Permission.findOrCreate({
      where: { key: perm.key },
      defaults: {
        key: perm.key,
        displayName: perm.displayName,
        moduleId,
      },
    });
  }

  for (const roleDef of SYSTEM_ROLES) {
    await Role.findOrCreate({
      where: { name: roleDef.name, organizationId: null },
      defaults: {
        name: roleDef.name,
        description: roleDef.description,
        isSystem: true,
        organizationId: null,
      },
    });
  }

  const roleByName = new Map<string, number>();
  const allRoles = await Role.findAll({ where: { isSystem: true }, attributes: ['id', 'name'] });
  for (const r of allRoles) {
    roleByName.set(r.name, r.id);
  }

  const permissionByKey = new Map<string, number>();
  const allPermissions = await Permission.findAll({ attributes: ['id', 'key'] });
  for (const p of allPermissions) {
    permissionByKey.set(p.key, p.id);
  }

  for (const rp of ROLE_PERMISSIONS) {
    const roleId = roleByName.get(rp.roleName);
    if (!roleId) {
      console.warn(`Bootstrap: Role '${rp.roleName}' not found`);
      continue;
    }
    const permissionId = permissionByKey.get(rp.permissionKey);
    if (!permissionId) {
      console.warn(`Bootstrap: Permission '${rp.permissionKey}' not found`);
      continue;
    }
    await RolePermission.findOrCreate({
      where: { roleId, permissionId },
      defaults: {
        roleId,
        permissionId,
        accessLevel: rp.accessLevel as AccessLevel,
      },
    });
  }

  console.log('Bootstrap completed — all modules, permissions, roles, and role-permissions are present.');
}

/**
 * The Super Admin is defined only by SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD. Login checks those
 * values directly; this keeps a single backing user row so approvals and sessions have a user id.
 */
export async function syncSuperAdmin(): Promise<void> {
  const email = process.env.SUPERADMIN_EMAIL?.trim();
  const password = process.env.SUPERADMIN_PASSWORD;

  if (!email || !password) {
    console.warn('SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD not set — Super Admin login is disabled');
    return;
  }

  const superAdminRole = await Role.findOne({ where: { name: 'SuperAdmin', isSystem: true } });
  if (!superAdminRole) {
    console.warn('SuperAdmin role not found');
    return;
  }

  const emailOwner = await User.findOne({ where: { email } });
  if (emailOwner && emailOwner.roleId !== superAdminRole.id) {
    console.error(`SUPERADMIN_EMAIL ${email} belongs to a non-admin user — Super Admin not configured`);
    return;
  }

  const superAdmins = await User.findAll({ where: { roleId: superAdminRole.id }, order: [['id', 'ASC']] });
  const superAdmin = emailOwner ?? superAdmins[0];

  if (superAdmins.length > 1) {
    console.warn(`Found ${superAdmins.length} Super Admin records; only ${email} can sign in`);
  }

  if (!superAdmin) {
    const [platformOrg] = await OrganizationSetting.findOrCreate({
      where: { companyName: PLATFORM_ORG_NAME },
      defaults: { companyName: PLATFORM_ORG_NAME, businessAddress: 'Platform' },
    });

    await User.create({
      firstName: 'Super',
      lastName: 'Admin',
      name: 'Super Admin',
      email,
      password: await bcrypt.hash(password, 12),
      phoneNumber: '+1-000-000-0000',
      organizationId: platformOrg.id,
      roleId: superAdminRole.id,
      status: 'ACTIVE',
    });
    console.log(`Super Admin ready: ${email}`);
    return;
  }

  // The stored hash only detects .env password changes; it is never used to sign in.
  const passwordChanged = !superAdmin.password || !(await bcrypt.compare(password, superAdmin.password));
  const updates: Partial<Pick<User, 'email' | 'password' | 'refreshToken' | 'status'>> = { status: 'ACTIVE' };

  if (superAdmin.email !== email) {
    updates.email = email;
  }
  if (passwordChanged || updates.email) {
    updates.password = await bcrypt.hash(password, 12);
    updates.refreshToken = null;
  }

  await superAdmin.update(updates);
  console.log(`Super Admin ready: ${email}${updates.refreshToken === null ? ' (credentials changed, sessions reset)' : ''}`);
}
