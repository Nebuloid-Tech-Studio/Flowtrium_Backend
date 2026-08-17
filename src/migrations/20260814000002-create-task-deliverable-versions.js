'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('task_deliverable_versions');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('task_deliverable_versions', {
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
      deliverableId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'task_deliverables',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      versionNumber: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      deliveryType: {
        type: Sequelize.ENUM('FILE', 'DESIGN', 'LINK'),
        allowNull: false,
        defaultValue: 'FILE',
      },
      originalName: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      fileName: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      storageKey: {
        type: Sequelize.STRING(500),
        allowNull: true,
      },
      mimeType: {
        type: Sequelize.STRING(100),
        allowNull: true,
      },
      fileSize: {
        type: Sequelize.INTEGER,
        allowNull: true,
      },
      url: {
        type: Sequelize.STRING(2048),
        allowNull: true,
      },
      approvalStatus: {
        type: Sequelize.ENUM(
          'DRAFT',
          'PENDING_APPROVAL',
          'CHANGES_REQUESTED',
          'APPROVED',
          'REJECTED'
        ),
        allowNull: true,
      },
      submittedBy: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: {
          model: 'users',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      submittedAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      decidedBy: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: {
          model: 'users',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      decisionComment: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      decidedAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      uploadedBy: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: {
          model: 'users',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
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

    await queryInterface.addConstraint('task_deliverable_versions', {
      type: 'unique',
      fields: ['deliverableId', 'versionNumber'],
      name: 'task_deliverable_versions_deliverable_version_uniq',
    });

    await queryInterface.addIndex('task_deliverable_versions', ['organizationId'], {
      name: 'task_deliverable_versions_organization_id_index',
    });

    await queryInterface.addIndex('task_deliverable_versions', ['deliverableId'], {
      name: 'task_deliverable_versions_deliverable_id_index',
    });

    await queryInterface.addIndex('task_deliverable_versions', ['approvalStatus'], {
      name: 'task_deliverable_versions_approval_status_index',
    });
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.dropTable('task_deliverable_versions');
    await queryInterface.sequelize.query(
      'DROP TYPE IF EXISTS "enum_task_deliverable_versions_approvalStatus";'
    );
    await queryInterface.sequelize.query(
      'DROP TYPE IF EXISTS "enum_task_deliverable_versions_deliveryType";'
    );
  },
};
