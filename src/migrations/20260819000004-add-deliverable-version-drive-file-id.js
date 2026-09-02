'use strict';
const Sequelize = require('sequelize');

module.exports = {
  up: async (queryInterface) => {
    const exists = await queryInterface.columnExists('task_deliverable_versions', 'driveFileId');
    if (exists) {
      return;
    }

    await queryInterface.addColumn('task_deliverable_versions', 'driveFileId', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });

    await queryInterface.addIndex('task_deliverable_versions', ['driveFileId'], {
      name: 'task_deliverable_versions_drive_file_id_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.removeIndex('task_deliverable_versions', 'task_deliverable_versions_drive_file_id_index');
    await queryInterface.removeColumn('task_deliverable_versions', 'driveFileId');
  },
};
