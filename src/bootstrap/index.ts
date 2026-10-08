import { Module } from '../models/module.model';
import { Permission } from '../models/permission.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import bcrypt from 'bcryptjs';
import { OrganizationSetting } from '../models/organization.model';
import { RolePermission } from '../models/role-permission.model';
import { AccessLevel } from '../types';
import { MODULES, PERMISSIONS, SYSTEM_ROLES, ROLE_PERMISSIONS } from './data';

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

export async function createSuperAdmin(): Promise<void> {
  const email = process.env.SUPERADMIN_EMAIL;
  const password = process.env.SUPERADMIN_PASSWORD;

  if (!email || !password) {
    console.warn('SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD not set — skipping Super Admin creation');
    return;
  }

  const existingSuperAdmin = await User.findOne({ where: { email } });

  if (existingSuperAdmin) {
    console.log('Super Admin already exists');
    return;
  }

  // Create or find Platform organization
  const [platformOrg] = await OrganizationSetting.findOrCreate({
    where: { companyName: 'Flowtrium Platform' },
    defaults: { companyName: 'Flowtrium Platform', businessAddress: 'Platform' },
  });

  const superAdminRole = await Role.findOne({ where: { name: 'SuperAdmin', isSystem: true } });
  
  if (!superAdminRole) {
    console.warn('SuperAdmin role not found');
    return;
  }

  const hashedPassword = await bcrypt.hash(password, 12);

  await User.create({
    firstName: 'Super',
    lastName: 'Admin',
    name: 'Super Admin',
    email,
    password: hashedPassword,
    phoneNumber: '+1-000-000-0000',
    organizationId: platformOrg.id,
    roleId: superAdminRole.id,
    status: 'ACTIVE',
  });

  console.log(`Super Admin created: ${email}`);
}
