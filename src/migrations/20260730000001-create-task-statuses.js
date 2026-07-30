'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('task_statuses');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('task_statuses', {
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
      name: {
        type: Sequelize.STRING(100),
        allowNull: false,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      color: {
        type: Sequelize.STRING(20),
        allowNull: false,
      },
      sortOrder: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      isDefault: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      isCompleted: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      isArchived: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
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

    await queryInterface.addConstraint('task_statuses', {
      fields: ['organizationId', 'name'],
      type: 'unique',
      name: 'task_statuses_organization_id_name_unique',
    });

    await queryInterface.addIndex('task_statuses', ['organizationId'], {
      name: 'task_statuses_organization_id_index',
    });

    await queryInterface.addIndex('task_statuses', ['sortOrder'], {
      name: 'task_statuses_sort_order_index',
    });

    await queryInterface.addIndex('task_statuses', ['isDefault'], {
      name: 'task_statuses_is_default_index',
    });

    await queryInterface.addIndex('task_statuses', ['isCompleted'], {
      name: 'task_statuses_is_completed_index',
    });

    await queryInterface.addIndex('task_statuses', ['isArchived'], {
      name: 'task_statuses_is_archived_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('task_statuses');
  },
};
