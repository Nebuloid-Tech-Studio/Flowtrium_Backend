'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const table = await queryInterface.describeTable('users');

    // 1. Add all new columns as nullable (no FK constraints yet)
    if (!table.organizationId) {
      await queryInterface.addColumn('users', 'organizationId', {
        type: Sequelize.UUID,
        allowNull: true,
      });
    }

    if (!table.roleId) {
      await queryInterface.addColumn('users', 'roleId', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

    if (!table.departmentId) {
      await queryInterface.addColumn('users', 'departmentId', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

    if (!table.employeeCode) {
      await queryInterface.addColumn('users', 'employeeCode', {
        type: Sequelize.STRING(50),
        allowNull: true,
      });
    }

    if (!table.designation) {
      await queryInterface.addColumn('users', 'designation', {
        type: Sequelize.STRING(100),
        allowNull: true,
      });
    }

    if (!table.avatar) {
      await queryInterface.addColumn('users', 'avatar', {
        type: Sequelize.STRING(500),
        allowNull: true,
      });
    }

    if (!table.status) {
      await queryInterface.addColumn('users', 'status', {
        type: Sequelize.ENUM('ACTIVE', 'INACTIVE'),
        allowNull: true,
        defaultValue: 'ACTIVE',
      });
    }

    if (!table.lastLogin) {
      await queryInterface.addColumn('users', 'lastLogin', {
        type: Sequelize.DATE,
        allowNull: true,
      });
    }

    // 2. Find or create default organization
    const orgs = await queryInterface.sequelize.query(
      `SELECT id FROM organization_settings LIMIT 1`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );

    let orgId;
    if (orgs.length > 0) {
      orgId = orgs[0].id;
    } else {
      const rows = await queryInterface.sequelize.query(
        `INSERT INTO organization_settings (id, "companyName", "businessAddress", "createdAt", "updatedAt")
         VALUES (uuid_generate_v4(), 'Default Organization', 'N/A', NOW(), NOW())
         RETURNING id`,
        { type: queryInterface.sequelize.QueryTypes.SELECT },
      );
      orgId = rows[0].id;
    }

    // 3. Find or create roles for the default org
    const roleNames = ['OWNER', 'MANAGER', 'EMPLOYEE'];
    const roleDescriptions = {
      OWNER: 'Full system access',
      MANAGER: 'Can manage projects and team members',
      EMPLOYEE: 'Can view and interact with assigned work',
    };
    const roleMap = {};

    for (const roleName of roleNames) {
      const existing = await queryInterface.sequelize.query(
        `SELECT id FROM roles WHERE name = :name AND "organizationId" = :orgId LIMIT 1`,
        {
          replacements: { name: roleName, orgId },
          type: queryInterface.sequelize.QueryTypes.SELECT,
        },
      );

      if (existing.length > 0) {
        roleMap[roleName] = existing[0].id;
      } else {
        const rows = await queryInterface.sequelize.query(
          `INSERT INTO roles (name, description, "isSystem", "organizationId", "createdAt", "updatedAt")
           VALUES (:name, :description, false, :orgId, NOW(), NOW())
           RETURNING id`,
          {
            replacements: {
              name: roleName,
              description: roleDescriptions[roleName],
              orgId,
            },
            type: queryInterface.sequelize.QueryTypes.SELECT,
          },
        );
        roleMap[roleName] = rows[0].id;
      }
    }

    // 4. Backfill existing users with the default org and map old role to new roleId
    const hasOldRole = table.role !== undefined;
    if (hasOldRole) {
      await queryInterface.sequelize.query(
        `UPDATE users SET
          "organizationId" = :orgId,
          "roleId" = CASE role
            WHEN 'OWNER' THEN :ownerRoleId
            WHEN 'MANAGER' THEN :managerRoleId
            WHEN 'EMPLOYEE' THEN :employeeRoleId
            ELSE :employeeRoleId
          END,
          status = 'ACTIVE'
         WHERE "organizationId" IS NULL`,
        {
          replacements: {
            orgId,
            ownerRoleId: roleMap.OWNER,
            managerRoleId: roleMap.MANAGER,
            employeeRoleId: roleMap.EMPLOYEE,
          },
        },
      );
    }

    // 5. Validate: no NULL organizationId should remain
    const nullOrgs = await queryInterface.sequelize.query(
      `SELECT COUNT(*)::int AS count FROM users WHERE "organizationId" IS NULL`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    if (Number(nullOrgs[0].count) > 0) {
      throw new Error(
        `Migration aborted: ${nullOrgs[0].count} user(s) still have NULL organizationId`,
      );
    }

    // 6. Validate: no NULL roleId should remain
    const nullRoles = await queryInterface.sequelize.query(
      `SELECT COUNT(*)::int AS count FROM users WHERE "roleId" IS NULL`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    if (Number(nullRoles[0].count) > 0) {
      throw new Error(
        `Migration aborted: ${nullRoles[0].count} user(s) still have NULL roleId`,
      );
    }

    // 7. Drop the old role ENUM column (safe now — data migrated to roleId)
    if (table.role) {
      await queryInterface.removeColumn('users', 'role');
    }

    // 8. Set organizationId to NOT NULL
    if (table.organizationId && !table.organizationId.allowNull) {
      await queryInterface.sequelize.query(
        `ALTER TABLE "users" ALTER COLUMN "organizationId" SET NOT NULL`,
      );
    }

    // 9. Set roleId to NOT NULL
    if (table.roleId && !table.roleId.allowNull) {
      await queryInterface.sequelize.query(
        `ALTER TABLE "users" ALTER COLUMN "roleId" SET NOT NULL`,
      );
    }

    // 10. Set status to NOT NULL (rows already have 'ACTIVE')
    if (table.status && !table.status.allowNull) {
      await queryInterface.sequelize.query(
        `ALTER TABLE "users" ALTER COLUMN "status" SET NOT NULL`,
      );
    }

    // 11-14. Add constraints, skip if already exist
    const constraintsResult = await queryInterface.sequelize.query(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    const existingConstraints = constraintsResult.map(function(r) { return r.conname; });

    if (!existingConstraints.includes('fk_users_organization')) {
      await queryInterface.addConstraint('users', {
        fields: ['organizationId'],
        type: 'foreign key',
        name: 'fk_users_organization',
        references: {
          table: 'organization_settings',
          field: 'id',
        },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      });
    }

    if (!existingConstraints.includes('fk_users_role') && !existingConstraints.includes('users_roleId_fkey')) {
      await queryInterface.addConstraint('users', {
        fields: ['roleId'],
        type: 'foreign key',
        name: 'fk_users_role',
        references: {
          table: 'roles',
          field: 'id',
        },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      });
    }

    if (!existingConstraints.includes('fk_users_department') && !existingConstraints.includes('users_departmentId_fkey')) {
      await queryInterface.addConstraint('users', {
        fields: ['departmentId'],
        type: 'foreign key',
        name: 'fk_users_department',
        references: {
          table: 'departments',
          field: 'id',
        },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      });
    }

    if (!existingConstraints.includes('unique_org_employee_code')) {
      await queryInterface.addConstraint('users', {
        fields: ['organizationId', 'employeeCode'],
        type: 'unique',
        name: 'unique_org_employee_code',
      });
    }
  },

  down: async (queryInterface, Sequelize) => {
    // Remove constraints (reverse order)
    await queryInterface.removeConstraint('users', 'unique_org_employee_code').catch(() => {});
    await queryInterface.removeConstraint('users', 'fk_users_department').catch(() => {});
    await queryInterface.removeConstraint('users', 'fk_users_role').catch(() => {});
    await queryInterface.removeConstraint('users', 'fk_users_organization').catch(() => {});

    // Remove new columns
    await queryInterface.removeColumn('users', 'lastLogin');
    await queryInterface.removeColumn('users', 'status');
    await queryInterface.removeColumn('users', 'avatar');
    await queryInterface.removeColumn('users', 'designation');
    await queryInterface.removeColumn('users', 'employeeCode');
    await queryInterface.removeColumn('users', 'departmentId');
    await queryInterface.removeColumn('users', 'roleId');
    await queryInterface.removeColumn('users', 'organizationId');

    // Restore the role ENUM column
    await queryInterface.addColumn('users', 'role', {
      type: Sequelize.ENUM('OWNER', 'MANAGER', 'EMPLOYEE'),
      allowNull: false,
      defaultValue: 'EMPLOYEE',
    });
  },
};
