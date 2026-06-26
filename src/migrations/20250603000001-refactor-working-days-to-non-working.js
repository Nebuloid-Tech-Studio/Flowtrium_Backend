'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.createTable('organization_non_working_days', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        defaultValue: Sequelize.literal('uuid_generate_v4()'),
        allowNull: false,
      },
      organizationId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'organization_settings',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      dayOfWeek: {
        type: Sequelize.ENUM('MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'),
        allowNull: false,
      },
      createdAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      updatedAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
    });

    await queryInterface.addIndex('organization_non_working_days', ['dayOfWeek']);

    await queryInterface.sequelize.query(`
      INSERT INTO organization_non_working_days (id, "organizationId", "dayOfWeek", "createdAt", "updatedAt")
      SELECT id, "organizationId", "dayOfWeek", "createdAt", "updatedAt"
      FROM organization_working_days
      WHERE "isWorkingDay" = false
    `);

    await queryInterface.dropTable('organization_working_days');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_organization_working_days_dayOfWeek";');
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.sequelize.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";');

    await queryInterface.createTable('organization_working_days', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        defaultValue: Sequelize.literal('uuid_generate_v4()'),
        allowNull: false,
      },
      organizationId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'organization_settings',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      dayOfWeek: {
        type: Sequelize.ENUM('MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'),
        allowNull: false,
      },
      isWorkingDay: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      createdAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      updatedAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
    });

    await queryInterface.sequelize.query(`
      INSERT INTO organization_working_days (id, "organizationId", "dayOfWeek", "isWorkingDay", "createdAt", "updatedAt")
      SELECT
        uuid_generate_v4(),
        nwd."organizationId",
        dow.day_of_week,
        CASE WHEN nwd."dayOfWeek" IS NOT NULL THEN false ELSE true END,
        NOW(),
        NOW()
      FROM (
        SELECT DISTINCT "organizationId" FROM organization_non_working_days
      ) orgs
      CROSS JOIN (
        VALUES ('MONDAY'), ('TUESDAY'), ('WEDNESDAY'), ('THURSDAY'), ('FRIDAY'), ('SATURDAY'), ('SUNDAY')
      ) dow(day_of_week)
      LEFT JOIN organization_non_working_days nwd
        ON nwd."organizationId" = orgs."organizationId"
        AND nwd."dayOfWeek" = dow.day_of_week
    `);

    await queryInterface.dropTable('organization_non_working_days');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_organization_non_working_days_dayOfWeek";');
  },
};
