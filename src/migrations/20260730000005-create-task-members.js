'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('task_members');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('task_members', {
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
      joinedAt: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.NOW,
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

    await queryInterface.addConstraint('task_members', {
      fields: ['taskId', 'userId'],
      type: 'unique',
      name: 'task_members_task_id_user_id_unique',
    });

    await queryInterface.addIndex('task_members', ['organizationId'], {
      name: 'task_members_organization_id_index',
    });

    await queryInterface.addIndex('task_members', ['taskId'], {
      name: 'task_members_task_id_index',
    });

    await queryInterface.addIndex('task_members', ['userId'], {
      name: 'task_members_user_id_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('task_members');
  },
};
