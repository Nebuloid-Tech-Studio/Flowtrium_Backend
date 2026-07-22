'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const table = await queryInterface.describeTable('organization_working_schedules');
    if (!table.shiftType) {
      await queryInterface.addColumn('organization_working_schedules', 'shiftType', {
        type: Sequelize.ENUM('MORNING', 'AFTERNOON', 'EVENING', 'NIGHT', 'CUSTOM'),
        allowNull: false,
        defaultValue: 'CUSTOM',
      });
    }
  },

  down: async (queryInterface) => {
    await queryInterface.removeColumn('organization_working_schedules', 'shiftType');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_organization_working_schedules_shiftType";');
  },
};
