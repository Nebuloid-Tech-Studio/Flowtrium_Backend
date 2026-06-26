'use strict';

const ROLES = [
  { id: 1, organizationId: null, name: 'Owner', description: 'Full system access', isSystem: true },
  { id: 2, organizationId: null, name: 'Manager', description: 'Can manage projects and team members', isSystem: true },
  { id: 3, organizationId: null, name: 'Employee', description: 'Can view and interact with assigned work', isSystem: true },
];

const ROLE_PERMISSIONS = [
  // ─── Owner: FULL on everything ───
  ...Array.from({ length: 32 }, (_, i) => ({
    roleId: 1,
    permissionId: i + 1,
    accessLevel: 'FULL',
  })),

  // ─── Manager ───
  // Users
  { roleId: 2, permissionId: 1, accessLevel: 'VIEW' },
  // Projects
  { roleId: 2, permissionId: 5, accessLevel: 'VIEW' },
  { roleId: 2, permissionId: 6, accessLevel: 'CREATE_UPDATE' },
  { roleId: 2, permissionId: 7, accessLevel: 'CREATE_UPDATE' },
  // Tasks
  { roleId: 2, permissionId: 9, accessLevel: 'VIEW' },
  { roleId: 2, permissionId: 10, accessLevel: 'CREATE_UPDATE' },
  { roleId: 2, permissionId: 11, accessLevel: 'CREATE_UPDATE' },
  // Approvals
  { roleId: 2, permissionId: 13, accessLevel: 'VIEW' },
  { roleId: 2, permissionId: 14, accessLevel: 'CREATE_UPDATE' },
  // Files
  { roleId: 2, permissionId: 17, accessLevel: 'VIEW' },
  { roleId: 2, permissionId: 18, accessLevel: 'CREATE_UPDATE' },
  { roleId: 2, permissionId: 19, accessLevel: 'CREATE_UPDATE' },
  // Reports
  { roleId: 2, permissionId: 21, accessLevel: 'VIEW' },
  // Analytics
  { roleId: 2, permissionId: 25, accessLevel: 'VIEW' },
  // Settings
  { roleId: 2, permissionId: 29, accessLevel: 'VIEW' },

  // ─── Employee ───
  // Tasks
  { roleId: 3, permissionId: 9, accessLevel: 'VIEW' },
  // Approvals
  { roleId: 3, permissionId: 13, accessLevel: 'VIEW' },
  // Files
  { roleId: 3, permissionId: 17, accessLevel: 'VIEW' },
];

module.exports = {
  up: async (queryInterface) => {
    const existingRoles = await queryInterface.sequelize.query(
      "SELECT COUNT(*) as count FROM roles",
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    if (Number(existingRoles[0].count) > 0) {
      return;
    }

    const now = new Date();
    const rolesWithTimestamps = ROLES.map((r) => ({ ...r, createdAt: now, updatedAt: now }));
    const rpWithTimestamps = ROLE_PERMISSIONS.map((rp) => ({ ...rp, createdAt: now, updatedAt: now }));

    await queryInterface.bulkInsert('roles', rolesWithTimestamps);
    await queryInterface.bulkInsert('role_permissions', rpWithTimestamps);
  },

  down: async (queryInterface) => {
    await queryInterface.bulkDelete('role_permissions', {
      roleId: ROLES.map((r) => r.id),
    });
    await queryInterface.bulkDelete('roles', { id: ROLES.map((r) => r.id) });
  },
};
