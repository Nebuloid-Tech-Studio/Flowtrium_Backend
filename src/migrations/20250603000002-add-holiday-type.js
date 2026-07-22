'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const table = await queryInterface.describeTable('organization_holidays');
    if (!table.holidayType) {
      await queryInterface.addColumn('organization_holidays', 'holidayType', {
        type: Sequelize.ENUM('NATIONAL', 'COMPANY', 'FESTIVAL', 'OPTIONAL'),
        allowNull: false,
        defaultValue: 'COMPANY',
      });
    }
  },

  down: async (queryInterface) => {
    await queryInterface.removeColumn('organization_holidays', 'holidayType');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_organization_holidays_holidayType";');
  },
};
