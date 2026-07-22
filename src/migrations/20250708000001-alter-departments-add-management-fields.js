'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const table = await queryInterface.describeTable('departments');

    if (!table.departmentHeadId) {
      await queryInterface.addColumn('departments', 'departmentHeadId', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

    if (!table.status) {
      await queryInterface.addColumn('departments', 'status', {
        type: Sequelize.ENUM('ACTIVE', 'INACTIVE'),
        allowNull: false,
        defaultValue: 'ACTIVE',
      });
    }

    if (!table.createdBy) {
      await queryInterface.addColumn('departments', 'createdBy', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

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
        references: {
          table: 'users',
          field: 'id',
        },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      });
    }

    if (!existingConstraints.includes('fk_departments_created_by')) {
      await queryInterface.addConstraint('departments', {
        fields: ['createdBy'],
        type: 'foreign key',
        name: 'fk_departments_created_by',
        references: {
          table: 'users',
          field: 'id',
        },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      });
    }
  },

  down: async (queryInterface) => {
    await queryInterface.removeConstraint('departments', 'fk_departments_department_head').catch(() => {});
    await queryInterface.removeConstraint('departments', 'fk_departments_created_by').catch(() => {});
    await queryInterface.removeColumn('departments', 'createdBy');
    await queryInterface.removeColumn('departments', 'status');
    await queryInterface.removeColumn('departments', 'departmentHeadId');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_departments_status";');
  },
};
