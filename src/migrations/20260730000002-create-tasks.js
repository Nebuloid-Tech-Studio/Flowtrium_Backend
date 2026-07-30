'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('tasks');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('tasks', {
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
      projectId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'projects',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      departmentId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: {
          model: 'departments',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      assigneeId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: {
          model: 'users',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      title: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      priority: {
        type: Sequelize.ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT'),
        allowNull: false,
        defaultValue: 'MEDIUM',
      },
      statusId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'task_statuses',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      progress: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      deadline: {
        type: Sequelize.DATEONLY,
        allowNull: true,
      },
      estimatedHours: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      actualHours: {
        type: Sequelize.FLOAT,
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

    await queryInterface.addIndex('tasks', ['organizationId'], {
      name: 'tasks_organization_id_index',
    });

    await queryInterface.addIndex('tasks', ['projectId'], {
      name: 'tasks_project_id_index',
    });

    await queryInterface.addIndex('tasks', ['departmentId'], {
      name: 'tasks_department_id_index',
    });

    await queryInterface.addIndex('tasks', ['assigneeId'], {
      name: 'tasks_assignee_id_index',
    });

    await queryInterface.addIndex('tasks', ['statusId'], {
      name: 'tasks_status_id_index',
    });

    await queryInterface.addIndex('tasks', ['priority'], {
      name: 'tasks_priority_index',
    });

    await queryInterface.addIndex('tasks', ['deadline'], {
      name: 'tasks_deadline_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('tasks');
  },
};
