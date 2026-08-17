'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('task_deliverables');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('task_deliverables', {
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
      taskId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'tasks',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      name: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      requiresApproval: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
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
      latestVersionNumber: {
        type: Sequelize.INTEGER,
        allowNull: true,
      },
      sortOrder: {
        type: Sequelize.INTEGER,
        allowNull: true,
      },
      createdBy: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: {
          model: 'users',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      updatedBy: {
        type: Sequelize.INTEGER,
        allowNull: true,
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

    await queryInterface.addIndex('task_deliverables', ['organizationId'], {
      name: 'task_deliverables_organization_id_index',
    });

    await queryInterface.addIndex('task_deliverables', ['taskId'], {
      name: 'task_deliverables_task_id_index',
    });

    await queryInterface.addIndex('task_deliverables', ['approvalStatus'], {
      name: 'task_deliverables_approval_status_index',
    });
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.dropTable('task_deliverables');
    await queryInterface.sequelize.query(
      'DROP TYPE IF EXISTS "enum_task_deliverables_approvalStatus";'
    );
  },
};
