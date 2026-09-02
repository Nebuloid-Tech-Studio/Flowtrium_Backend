'use strict';
const Sequelize = require('sequelize');

module.exports = {
  up: async (queryInterface) => {
    const exists = await queryInterface.columnExists('projects', 'driveFolderId');
    if (exists) {
      return;
    }

    await queryInterface.addColumn('projects', 'driveFolderId', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });

    await queryInterface.addIndex('projects', ['driveFolderId'], {
      name: 'projects_drive_folder_id_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.removeIndex('projects', 'projects_drive_folder_id_index');
    await queryInterface.removeColumn('projects', 'driveFolderId');
  },
};
