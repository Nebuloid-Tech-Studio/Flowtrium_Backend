'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const table = await queryInterface.describeTable('departments');

    // ── 1. Add code column (nullable first, backfill, then NOT NULL) ──
    if (!table.code) {
      await queryInterface.addColumn('departments', 'code', {
        type: Sequelize.STRING(50),
        allowNull: true,
      });
    }

    const codeRow = await queryInterface.sequelize.query(
      `SELECT COUNT(*) AS cnt FROM departments WHERE code IS NULL`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    if (Number(codeRow[0].cnt) > 0) {
      // Backfill: first 3 chars of name, uppercased
      await queryInterface.sequelize.query(
        `UPDATE departments SET code = UPPER(LEFT(TRIM(name), 3)) WHERE code IS NULL`,
      );
      // Resolve conflicts within same org by appending id
      await queryInterface.sequelize.query(`
        UPDATE departments d
        SET code = d.code || d.id::text
        WHERE EXISTS (
          SELECT 1 FROM departments d2
          WHERE d2.organizationId = d.organizationId
            AND d2.code = d.code
            AND d2.id < d.id
        )
      `);
    }

    // ── 2. Add parentDepartmentId (self-reference FK) ──
    if (!table.parentDepartmentId) {
      await queryInterface.addColumn('departments', 'parentDepartmentId', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

    // ── 3. Add updatedBy (FK → users.id) ──
    if (!table.updatedBy) {
      await queryInterface.addColumn('departments', 'updatedBy', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

    // ── 4. Resolve existing constraints ──
    const constraintsResult = await queryInterface.sequelize.query(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'departments'::regclass`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    const existingConstraints = constraintsResult.map((r) => r.conname);

    // ── 5. Rename departmentHeadId → headOfDepartmentId ──
    if (table.departmentHeadId) {
      if (existingConstraints.includes('fk_departments_department_head')) {
        await queryInterface.removeConstraint('departments', 'fk_departments_department_head');
      }
      if (existingConstraints.includes('departments_departmentHeadId_fkey')) {
        await queryInterface.removeConstraint('departments', 'departments_departmentHeadId_fkey');
      }
      await queryInterface.renameColumn('departments', 'departmentHeadId', 'headOfDepartmentId');
    } else if (!table.headOfDepartmentId) {
      await queryInterface.addColumn('departments', 'headOfDepartmentId', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

    // ── 6. Fetch fresh constraint list ──
    const freshConstraints = await queryInterface.sequelize.query(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'departments'::regclass`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    const freshCons = freshConstraints.map((r) => r.conname);

    // ── 7. Add FK constraints ──
    if (!freshCons.includes('fk_departments_head')) {
      await queryInterface.addConstraint('departments', {
        fields: ['headOfDepartmentId'],
        type: 'foreign key',
        name: 'fk_departments_head',
        references: { table: 'users', field: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      });
    }

    if (!freshCons.includes('fk_departments_parent')) {
      await queryInterface.addConstraint('departments', {
        fields: ['parentDepartmentId'],
        type: 'foreign key',
        name: 'fk_departments_parent',
        references: { table: 'departments', field: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      });
    }

    if (!freshCons.includes('fk_departments_updated_by')) {
      await queryInterface.addConstraint('departments', {
        fields: ['updatedBy'],
        type: 'foreign key',
        name: 'fk_departments_updated_by',
        references: { table: 'users', field: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      });
    }

    // ── 8. Extend status ENUM ──
    await queryInterface.sequelize.query(
      `ALTER TYPE enum_departments_status ADD VALUE IF NOT EXISTS 'ARCHIVED'`,
    );

    // ── 9. Add indexes ──
    const indexResult = await queryInterface.sequelize.query(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'departments'`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    const indexNames = indexResult.map((r) => r.indexname);

    if (!indexNames.includes('departments_organization_id_name_unique')) {
      await queryInterface.addIndex('departments', ['organizationId', 'name'], {
        unique: true,
        name: 'departments_organization_id_name_unique',
      });
    }

    if (!indexNames.includes('departments_organization_id_code_unique')) {
      await queryInterface.addIndex('departments', ['organizationId', 'code'], {
        unique: true,
        name: 'departments_organization_id_code_unique',
      });
    }

    if (!indexNames.includes('departments_organization_id_index')) {
      await queryInterface.addIndex('departments', ['organizationId'], {
        name: 'departments_organization_id_index',
      });
    }

    if (!indexNames.includes('departments_status_index')) {
      await queryInterface.addIndex('departments', ['status'], {
        name: 'departments_status_index',
      });
    }

    if (!indexNames.includes('departments_head_of_department_id_index')) {
      await queryInterface.addIndex('departments', ['headOfDepartmentId'], {
        name: 'departments_head_of_department_id_index',
      });
    }

    if (!indexNames.includes('departments_parent_department_id_index')) {
      await queryInterface.addIndex('departments', ['parentDepartmentId'], {
        name: 'departments_parent_department_id_index',
      });
    }

    // ── 10. Set code to NOT NULL ──
    await queryInterface.sequelize.query(
      `ALTER TABLE departments ALTER COLUMN code SET NOT NULL`,
    );
  },

  down: async (queryInterface) => {
    // Remove indexes
    await queryInterface.removeIndex('departments', 'departments_parent_department_id_index').catch(() => {});
    await queryInterface.removeIndex('departments', 'departments_head_of_department_id_index').catch(() => {});
    await queryInterface.removeIndex('departments', 'departments_status_index').catch(() => {});
    await queryInterface.removeIndex('departments', 'departments_organization_id_index').catch(() => {});
    await queryInterface.removeIndex('departments', 'departments_organization_id_code_unique').catch(() => {});
    await queryInterface.removeIndex('departments', 'departments_organization_id_name_unique').catch(() => {});

    // Remove FK constraints
    await queryInterface.removeConstraint('departments', 'fk_departments_updated_by').catch(() => {});
    await queryInterface.removeConstraint('departments', 'fk_departments_parent').catch(() => {});
    await queryInterface.removeConstraint('departments', 'fk_departments_head').catch(() => {});

    // Remove columns
    await queryInterface.removeColumn('departments', 'updatedBy').catch(() => {});
    await queryInterface.removeColumn('departments', 'parentDepartmentId').catch(() => {});
    await queryInterface.removeColumn('departments', 'code').catch(() => {});

    // Rename headOfDepartmentId back to departmentHeadId
    const table = await queryInterface.describeTable('departments');
    if (table.headOfDepartmentId) {
      await queryInterface.renameColumn('departments', 'headOfDepartmentId', 'departmentHeadId');

      const constraintsResult = await queryInterface.sequelize.query(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'departments'::regclass`,
        { type: queryInterface.sequelize.QueryTypes.SELECT },
      );
      const existingConstraints = constraintsResult.map((r) => r.conname);
      if (!existingConstraints.includes('fk_departments_department_head')) {
        await queryInterface.addConstraint('departments', {
          fields: ['departmentHeadId'],
          type: 'foreign key',
          name: 'fk_departments_department_head',
          references: { table: 'users', field: 'id' },
          onDelete: 'SET NULL',
          onUpdate: 'CASCADE',
        });
      }
    }

    // Restore ENUM — remove ARCHIVED
    await queryInterface.sequelize.query(
      `ALTER TYPE enum_departments_status RENAME TO enum_departments_status_old`,
    );
    await queryInterface.sequelize.query(
      `CREATE TYPE enum_departments_status AS ENUM('ACTIVE', 'INACTIVE')`,
    );
    await queryInterface.sequelize.query(
      `ALTER TABLE departments ALTER COLUMN status TYPE enum_departments_status USING status::text::enum_departments_status`,
    );
    await queryInterface.sequelize.query(
      `DROP TYPE enum_departments_status_old`,
    );
  },
};
