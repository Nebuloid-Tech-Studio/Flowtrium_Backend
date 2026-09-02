'use strict';
const Sequelize = require('sequelize');

module.exports = {
  up: async (queryInterface) => {
    const exists = await queryInterface.columnExists('task_attachments', 'driveFileId');
    if (exists) {
      return;
    }

    await queryInterface.addColumn('task_attachments', 'driveFileId', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });

    await queryInterface.addIndex('task_attachments', ['driveFileId'], {
      name: 'task_attachments_drive_file_id_index',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.removeIndex('task_attachments', 'task_attachments_drive_file_id_index');
    await queryInterface.removeColumn('task_attachments', 'driveFileId');
  },
};
