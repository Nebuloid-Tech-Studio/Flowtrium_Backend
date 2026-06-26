'use strict';

const MODULES = [
  { id: 1, key: 'USERS', displayName: 'Users', sortOrder: 1 },
  { id: 2, key: 'PROJECTS', displayName: 'Projects', sortOrder: 2 },
  { id: 3, key: 'TASKS', displayName: 'Tasks', sortOrder: 3 },
  { id: 4, key: 'APPROVALS', displayName: 'Approvals', sortOrder: 4 },
  { id: 5, key: 'FILES', displayName: 'Files', sortOrder: 5 },
  { id: 6, key: 'REPORTS', displayName: 'Reports', sortOrder: 6 },
  { id: 7, key: 'ANALYTICS', displayName: 'Analytics', sortOrder: 7 },
  { id: 8, key: 'SETTINGS', displayName: 'Settings', sortOrder: 8 },
];

const PERMISSIONS = [
  // Users (moduleId: 1)
  { id: 1, moduleId: 1, key: 'VIEW_USERS', displayName: 'View Users' },
  { id: 2, moduleId: 1, key: 'CREATE_USERS', displayName: 'Create Users' },
  { id: 3, moduleId: 1, key: 'EDIT_USERS', displayName: 'Edit Users' },
  { id: 4, moduleId: 1, key: 'DELETE_USERS', displayName: 'Delete Users' },

  // Projects (moduleId: 2)
  { id: 5, moduleId: 2, key: 'VIEW_PROJECTS', displayName: 'View Projects' },
  { id: 6, moduleId: 2, key: 'CREATE_PROJECTS', displayName: 'Create Projects' },
  { id: 7, moduleId: 2, key: 'EDIT_PROJECTS', displayName: 'Edit Projects' },
  { id: 8, moduleId: 2, key: 'DELETE_PROJECTS', displayName: 'Delete Projects' },

  // Tasks (moduleId: 3)
  { id: 9, moduleId: 3, key: 'VIEW_TASKS', displayName: 'View Tasks' },
  { id: 10, moduleId: 3, key: 'CREATE_TASKS', displayName: 'Create Tasks' },
  { id: 11, moduleId: 3, key: 'EDIT_TASKS', displayName: 'Edit Tasks' },
  { id: 12, moduleId: 3, key: 'DELETE_TASKS', displayName: 'Delete Tasks' },

  // Approvals (moduleId: 4)
  { id: 13, moduleId: 4, key: 'VIEW_APPROVALS', displayName: 'View Approvals' },
  { id: 14, moduleId: 4, key: 'CREATE_APPROVALS', displayName: 'Create Approvals' },
  { id: 15, moduleId: 4, key: 'EDIT_APPROVALS', displayName: 'Edit Approvals' },
  { id: 16, moduleId: 4, key: 'DELETE_APPROVALS', displayName: 'Delete Approvals' },

  // Files (moduleId: 5)
  { id: 17, moduleId: 5, key: 'VIEW_FILES', displayName: 'View Files' },
  { id: 18, moduleId: 5, key: 'CREATE_FILES', displayName: 'Create Files' },
  { id: 19, moduleId: 5, key: 'EDIT_FILES', displayName: 'Edit Files' },
  { id: 20, moduleId: 5, key: 'DELETE_FILES', displayName: 'Delete Files' },

  // Reports (moduleId: 6)
  { id: 21, moduleId: 6, key: 'VIEW_REPORTS', displayName: 'View Reports' },
  { id: 22, moduleId: 6, key: 'CREATE_REPORTS', displayName: 'Create Reports' },
  { id: 23, moduleId: 6, key: 'EDIT_REPORTS', displayName: 'Edit Reports' },
  { id: 24, moduleId: 6, key: 'DELETE_REPORTS', displayName: 'Delete Reports' },

  // Analytics (moduleId: 7)
  { id: 25, moduleId: 7, key: 'VIEW_ANALYTICS', displayName: 'View Analytics' },
  { id: 26, moduleId: 7, key: 'CREATE_ANALYTICS', displayName: 'Create Analytics' },
  { id: 27, moduleId: 7, key: 'EDIT_ANALYTICS', displayName: 'Edit Analytics' },
  { id: 28, moduleId: 7, key: 'DELETE_ANALYTICS', displayName: 'Delete Analytics' },

  // Settings (moduleId: 8)
  { id: 29, moduleId: 8, key: 'VIEW_SETTINGS', displayName: 'View Settings' },
  { id: 30, moduleId: 8, key: 'CREATE_SETTINGS', displayName: 'Create Settings' },
  { id: 31, moduleId: 8, key: 'EDIT_SETTINGS', displayName: 'Edit Settings' },
  { id: 32, moduleId: 8, key: 'DELETE_SETTINGS', displayName: 'Delete Settings' },
];

module.exports = {
  up: async (queryInterface) => {
    const existingModules = await queryInterface.sequelize.query(
      "SELECT COUNT(*) as count FROM modules",
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    if (Number(existingModules[0].count) > 0) {
      return;
    }

    const now = new Date();
    const modulesWithTimestamps = MODULES.map((m) => ({ ...m, createdAt: now, updatedAt: now }));
    const permissionsWithTimestamps = PERMISSIONS.map((p) => ({ ...p, createdAt: now, updatedAt: now }));

    await queryInterface.bulkInsert('modules', modulesWithTimestamps);
    await queryInterface.bulkInsert('permissions', permissionsWithTimestamps);
  },

  down: async (queryInterface) => {
    await queryInterface.bulkDelete('permissions', { id: PERMISSIONS.map((p) => p.id) });
    await queryInterface.bulkDelete('modules', { id: MODULES.map((m) => m.id) });
  },
};
