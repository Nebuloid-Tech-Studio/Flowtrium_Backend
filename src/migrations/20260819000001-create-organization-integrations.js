'use strict';
const Sequelize = require('sequelize');

module.exports = {
  up: async (queryInterface) => {
    await queryInterface.createTable('organization_integrations', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        defaultValue: Sequelize.UUIDV4,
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
      provider: {
        type: 'enum_integration_provider',
        allowNull: false,
      },
      status: {
        type: 'enum_integration_status',
        allowNull: false,
        defaultValue: 'PENDING',
      },
      displayName: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      connectedByUserId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: {
          model: 'users',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      encryptedAccessToken: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      encryptedRefreshToken: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      tokenExpiresAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      scopes: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      driveType: {
        type: 'enum_drive_type',
        allowNull: true,
      },
      driveId: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      rootFolderId: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      lastError: {
        type: Sequelize.TEXT,
        allowNull: true,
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

    await queryInterface.addIndex('organization_integrations', ['organizationId'], {
      name: 'organization_integrations_organization_id_index',
    });

    await queryInterface.addIndex('organization_integrations', ['status'], {
      name: 'organization_integrations_status_index',
    });

    await queryInterface.addConstraint('organization_integrations', {
      type: 'unique',
      fields: ['organizationId', 'provider'],
      name: 'organization_integrations_org_provider_unique',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('organization_integrations');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_integration_provider"');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_integration_status"');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_drive_type"');
  },
};
