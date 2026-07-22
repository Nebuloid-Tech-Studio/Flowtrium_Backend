'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tableExists = await queryInterface.tableExists('project_templates');
    if (tableExists) {
      return;
    }

    await queryInterface.createTable('project_templates', {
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
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      defaultDepartmentId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: {
          model: 'departments',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      category: {
        type: Sequelize.ENUM(
          'WEB_DEVELOPMENT',
          'MOBILE_APP',
          'MARKETING',
          'UI_UX',
          'CUSTOM',
        ),
        allowNull: false,
        defaultValue: 'CUSTOM',
      },
      defaultStatus: {
        type: Sequelize.ENUM('ON_TRACK', 'AT_RISK', 'ON_HOLD'),
        allowNull: false,
        defaultValue: 'ON_TRACK',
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

    // — Unique constraint: organizationId + name —
    await queryInterface.addConstraint('project_templates', {
      fields: ['organizationId', 'name'],
      type: 'unique',
      name: 'project_templates_organization_id_name_unique',
    });

    // — Indexes —
    await queryInterface.addIndex('project_templates', ['organizationId'], {
      name: 'project_templates_organization_id_index',
    });

    await queryInterface.addIndex('project_templates', ['defaultDepartmentId'], {
      name: 'project_templates_default_department_id_index',
    });

    await queryInterface.addIndex('project_templates', ['createdBy'], {
      name: 'project_templates_created_by_index',
    });

    await queryInterface.addIndex('project_templates', ['category'], {
      name: 'project_templates_category_index',
    });

    await queryInterface.addIndex('project_templates', ['defaultStatus'], {
      name: 'project_templates_default_status_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('project_templates');
  },
};
