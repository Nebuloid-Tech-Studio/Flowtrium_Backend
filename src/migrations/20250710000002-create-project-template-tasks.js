'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('project_template_tasks');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('project_template_tasks', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        defaultValue: Sequelize.UUIDV4,
        allowNull: false,
      },
      templateId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'project_templates',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      taskName: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      defaultRoleId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: {
          model: 'roles',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      priority: {
        type: Sequelize.ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT'),
        allowNull: false,
        defaultValue: 'MEDIUM',
      },
      sortOrder: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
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

    // — Indexes —
    await queryInterface.addIndex('project_template_tasks', ['templateId'], {
      name: 'project_template_tasks_template_id_index',
    });

    await queryInterface.addIndex('project_template_tasks', ['defaultRoleId'], {
      name: 'project_template_tasks_default_role_id_index',
    });

    await queryInterface.addIndex('project_template_tasks', ['sortOrder'], {
      name: 'project_template_tasks_sort_order_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('project_template_tasks');
  },
};
