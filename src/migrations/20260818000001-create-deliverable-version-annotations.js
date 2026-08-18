'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('deliverable_version_annotations');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('deliverable_version_annotations', {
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
      versionId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'task_deliverable_versions',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: {
          model: 'users',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      x: {
        type: Sequelize.DOUBLE,
        allowNull: false,
      },
      y: {
        type: Sequelize.DOUBLE,
        allowNull: false,
      },
      comment: {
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

    await queryInterface.addIndex('deliverable_version_annotations', ['organizationId'], {
      name: 'deliverable_version_annotations_organization_id_index',
    });

    await queryInterface.addIndex('deliverable_version_annotations', ['versionId'], {
      name: 'deliverable_version_annotations_version_id_index',
    });

    await queryInterface.addIndex('deliverable_version_annotations', ['userId'], {
      name: 'deliverable_version_annotations_user_id_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('deliverable_version_annotations');
  },
};