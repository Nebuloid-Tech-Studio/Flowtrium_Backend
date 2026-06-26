'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.sequelize.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";');

    await queryInterface.createTable('organization_settings', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        defaultValue: Sequelize.literal('uuid_generate_v4()'),
        allowNull: false,
      },
      companyName: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      legalCompanyName: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      websiteUrl: {
        type: Sequelize.STRING(500),
        allowNull: true,
      },
      gstNumber: {
        type: Sequelize.STRING(50),
        allowNull: true,
      },
      vatNumber: {
        type: Sequelize.STRING(50),
        allowNull: true,
      },
      businessAddress: {
        type: Sequelize.TEXT,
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
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('organization_settings');
  },
};
