export interface ModuleDef {
  key: string;
  displayName: string;
  sortOrder: number;
}

export interface PermissionDef {
  key: string;
  displayName: string;
  moduleKey: string;
}

export interface SystemRoleDef {
  name: string;
  description: string;
}

export interface RolePermissionDef {
  roleName: string;
  permissionKey: string;
  accessLevel: 'NONE' | 'VIEW' | 'CREATE_UPDATE' | 'FULL';
}

export const MODULES: ModuleDef[] = [
  { key: 'ATTENDANCE', displayName: 'Attendance', sortOrder: 9 },
  { key: 'USERS', displayName: 'Users', sortOrder: 1 },
  { key: 'PROJECTS', displayName: 'Projects', sortOrder: 2 },
  { key: 'TASKS', displayName: 'Tasks', sortOrder: 3 },
  { key: 'APPROVALS', displayName: 'Approvals', sortOrder: 4 },
  { key: 'FILES', displayName: 'Files', sortOrder: 5 },
  { key: 'REPORTS', displayName: 'Reports', sortOrder: 6 },
  { key: 'ANALYTICS', displayName: 'Analytics', sortOrder: 7 },
  { key: 'SETTINGS', displayName: 'Settings', sortOrder: 8 },
];

export const PERMISSIONS: PermissionDef[] = [
  { key: 'VIEW_ATTENDANCE', displayName: 'View Attendance', moduleKey: 'ATTENDANCE' },
  { key: 'MANAGE_ATTENDANCE', displayName: 'View Team Attendance', moduleKey: 'ATTENDANCE' },
  { key: 'MANAGE_DEVICES', displayName: 'Manage Attendance Devices', moduleKey: 'ATTENDANCE' },
  { key: 'VIEW_USERS', displayName: 'View Users', moduleKey: 'USERS' },
  { key: 'CREATE_USERS', displayName: 'Create Users', moduleKey: 'USERS' },
  { key: 'EDIT_USERS', displayName: 'Edit Users', moduleKey: 'USERS' },
  { key: 'DELETE_USERS', displayName: 'Delete Users', moduleKey: 'USERS' },

  { key: 'VIEW_PROJECTS', displayName: 'View Projects', moduleKey: 'PROJECTS' },
  { key: 'CREATE_PROJECTS', displayName: 'Create Projects', moduleKey: 'PROJECTS' },
  { key: 'EDIT_PROJECTS', displayName: 'Edit Projects', moduleKey: 'PROJECTS' },
  { key: 'DELETE_PROJECTS', displayName: 'Delete Projects', moduleKey: 'PROJECTS' },

  { key: 'VIEW_TASKS', displayName: 'View Tasks', moduleKey: 'TASKS' },
  { key: 'CREATE_TASKS', displayName: 'Create Tasks', moduleKey: 'TASKS' },
  { key: 'EDIT_TASKS', displayName: 'Edit Tasks', moduleKey: 'TASKS' },
  { key: 'DELETE_TASKS', displayName: 'Delete Tasks', moduleKey: 'TASKS' },

  { key: 'VIEW_APPROVALS', displayName: 'View Approvals', moduleKey: 'APPROVALS' },
  { key: 'CREATE_APPROVALS', displayName: 'Create Approvals', moduleKey: 'APPROVALS' },
  { key: 'EDIT_APPROVALS', displayName: 'Edit Approvals', moduleKey: 'APPROVALS' },
  { key: 'DELETE_APPROVALS', displayName: 'Delete Approvals', moduleKey: 'APPROVALS' },

  { key: 'VIEW_FILES', displayName: 'View Files', moduleKey: 'FILES' },
  { key: 'CREATE_FILES', displayName: 'Create Files', moduleKey: 'FILES' },
  { key: 'EDIT_FILES', displayName: 'Edit Files', moduleKey: 'FILES' },
  { key: 'DELETE_FILES', displayName: 'Delete Files', moduleKey: 'FILES' },

  { key: 'VIEW_REPORTS', displayName: 'View Reports', moduleKey: 'REPORTS' },
  { key: 'CREATE_REPORTS', displayName: 'Create Reports', moduleKey: 'REPORTS' },
  { key: 'EDIT_REPORTS', displayName: 'Edit Reports', moduleKey: 'REPORTS' },
  { key: 'DELETE_REPORTS', displayName: 'Delete Reports', moduleKey: 'REPORTS' },

  { key: 'VIEW_ANALYTICS', displayName: 'View Analytics', moduleKey: 'ANALYTICS' },
  { key: 'CREATE_ANALYTICS', displayName: 'Create Analytics', moduleKey: 'ANALYTICS' },
  { key: 'EDIT_ANALYTICS', displayName: 'Edit Analytics', moduleKey: 'ANALYTICS' },
  { key: 'DELETE_ANALYTICS', displayName: 'Delete Analytics', moduleKey: 'ANALYTICS' },

  { key: 'VIEW_SETTINGS', displayName: 'View Settings', moduleKey: 'SETTINGS' },
  { key: 'CREATE_SETTINGS', displayName: 'Create Settings', moduleKey: 'SETTINGS' },
  { key: 'EDIT_SETTINGS', displayName: 'Edit Settings', moduleKey: 'SETTINGS' },
  { key: 'DELETE_SETTINGS', displayName: 'Delete Settings', moduleKey: 'SETTINGS' },
];

export const ALL_PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

export const SYSTEM_ROLES: SystemRoleDef[] = [
  { name: 'SuperAdmin', description: 'Flowtrium platform administrator' },
  { name: 'Owner', description: 'Full system access' },
  { name: 'Manager', description: 'Can manage projects and team members' },
  { name: 'Employee', description: 'Can view and interact with assigned work' },
  { name: 'Freelancer', description: 'External contributor with the same access as an Employee' },
];

export const ROLE_PERMISSIONS: RolePermissionDef[] = [
  ...['Manager', 'Employee', 'Freelancer'].map((roleName) => ({ roleName, permissionKey: 'VIEW_ATTENDANCE', accessLevel: 'VIEW' as const })),
  { roleName: 'Manager', permissionKey: 'MANAGE_ATTENDANCE', accessLevel: 'VIEW' },
  { roleName: 'Manager', permissionKey: 'MANAGE_DEVICES', accessLevel: 'CREATE_UPDATE' },
    ...['Owner'].flatMap((roleName) =>
    ALL_PERMISSION_KEYS.map((key) => ({
      roleName,
      permissionKey: key,
      accessLevel: 'FULL' as const,
    })),
  ),

  { roleName: 'Manager', permissionKey: 'VIEW_USERS', accessLevel: 'VIEW' },
  { roleName: 'Manager', permissionKey: 'VIEW_PROJECTS', accessLevel: 'VIEW' },
  { roleName: 'Manager', permissionKey: 'CREATE_PROJECTS', accessLevel: 'CREATE_UPDATE' },
  { roleName: 'Manager', permissionKey: 'EDIT_PROJECTS', accessLevel: 'CREATE_UPDATE' },
  { roleName: 'Manager', permissionKey: 'VIEW_TASKS', accessLevel: 'VIEW' },
  { roleName: 'Manager', permissionKey: 'CREATE_TASKS', accessLevel: 'CREATE_UPDATE' },
  { roleName: 'Manager', permissionKey: 'EDIT_TASKS', accessLevel: 'CREATE_UPDATE' },
  { roleName: 'Manager', permissionKey: 'VIEW_APPROVALS', accessLevel: 'VIEW' },
  { roleName: 'Manager', permissionKey: 'CREATE_APPROVALS', accessLevel: 'CREATE_UPDATE' },
  { roleName: 'Manager', permissionKey: 'VIEW_FILES', accessLevel: 'VIEW' },
  { roleName: 'Manager', permissionKey: 'CREATE_FILES', accessLevel: 'CREATE_UPDATE' },
  { roleName: 'Manager', permissionKey: 'EDIT_FILES', accessLevel: 'CREATE_UPDATE' },
  { roleName: 'Manager', permissionKey: 'VIEW_REPORTS', accessLevel: 'VIEW' },
  { roleName: 'Manager', permissionKey: 'VIEW_ANALYTICS', accessLevel: 'VIEW' },
  { roleName: 'Manager', permissionKey: 'VIEW_SETTINGS', accessLevel: 'VIEW' },

  { roleName: 'Employee', permissionKey: 'VIEW_TASKS', accessLevel: 'VIEW' },
  { roleName: 'Employee', permissionKey: 'VIEW_APPROVALS', accessLevel: 'VIEW' },
  { roleName: 'Employee', permissionKey: 'VIEW_FILES', accessLevel: 'VIEW' },

  { roleName: 'Freelancer', permissionKey: 'VIEW_TASKS', accessLevel: 'VIEW' },
  { roleName: 'Freelancer', permissionKey: 'VIEW_APPROVALS', accessLevel: 'VIEW' },
  { roleName: 'Freelancer', permissionKey: 'VIEW_FILES', accessLevel: 'VIEW' },
];
