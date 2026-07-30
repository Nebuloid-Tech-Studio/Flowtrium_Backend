'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('task_activity_logs');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('task_activity_logs', {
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
      action: {
        type: Sequelize.ENUM(
          'CREATED',
          'UPDATED',
          'STATUS_CHANGED',
          'ASSIGNED',
          'COMMENT_ADDED',
          'ATTACHMENT_UPLOADED',
          'SUBTASK_CREATED',
          'SUBTASK_COMPLETED',
          'OWNER_CHANGED',
          'PRIORITY_CHANGED',
          'COMPLETED'
        ),
        allowNull: false,
      },
      details: {
        type: Sequelize.JSONB,
        allowNull: true,
      },
      createdAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
    });

    await queryInterface.addIndex('task_activity_logs', ['organizationId'], {
      name: 'task_activity_logs_organization_id_index',
    });

    await queryInterface.addIndex('task_activity_logs', ['taskId'], {
      name: 'task_activity_logs_task_id_index',
    });

    await queryInterface.addIndex('task_activity_logs', ['userId'], {
      name: 'task_activity_logs_user_id_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('task_activity_logs');
  },
};
