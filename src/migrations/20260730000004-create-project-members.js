'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('project_members');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('project_members', {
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
      roleInProject: {
        type: Sequelize.STRING(100),
        allowNull: true,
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

    await queryInterface.addConstraint('project_members', {
      fields: ['projectId', 'userId'],
      type: 'unique',
      name: 'project_members_project_id_user_id_unique',
    });

    await queryInterface.addIndex('project_members', ['organizationId'], {
      name: 'project_members_organization_id_index',
    });

    await queryInterface.addIndex('project_members', ['projectId'], {
      name: 'project_members_project_id_index',
    });

    await queryInterface.addIndex('project_members', ['userId'], {
      name: 'project_members_user_id_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('project_members');
  },
};
