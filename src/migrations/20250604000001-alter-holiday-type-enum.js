'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const result = await queryInterface.sequelize.query(
      `SELECT enumlabel FROM pg_enum e JOIN pg_type t ON e.enumtypid = t.oid WHERE t.typname = 'enum_organization_holidays_holidayType' ORDER BY e.enumsortorder`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    const currentValues = result.map(function(r) { return r.enumlabel; });
    const targetValues = ['GAZETTED', 'PUBLIC', 'OPTIONAL', 'COMPANY'];
    if (JSON.stringify(currentValues) === JSON.stringify(targetValues)) {
      return;
    }

    await queryInterface.sequelize.query(`
      UPDATE "organization_holidays" SET "holidayType" = 'GAZETTED' WHERE "holidayType" = 'NATIONAL';
    `);
    await queryInterface.sequelize.query(`
      UPDATE "organization_holidays" SET "holidayType" = 'PUBLIC' WHERE "holidayType" = 'FESTIVAL';
    `);

    await queryInterface.sequelize.query(`
      CREATE TYPE "enum_organization_holidays_holidayType_new" AS ENUM('GAZETTED', 'PUBLIC', 'OPTIONAL', 'COMPANY');
    `);

    await queryInterface.sequelize.query(`
      ALTER TABLE "organization_holidays"
      ALTER COLUMN "holidayType" DROP DEFAULT;
    `);

    await queryInterface.sequelize.query(`
      ALTER TABLE "organization_holidays"
      ALTER COLUMN "holidayType" TYPE "enum_organization_holidays_holidayType_new"
      USING "holidayType"::text::"enum_organization_holidays_holidayType_new";
    `);

    await queryInterface.sequelize.query(`
      DROP TYPE "enum_organization_holidays_holidayType";
    `);

    await queryInterface.sequelize.query(`
      ALTER TYPE "enum_organization_holidays_holidayType_new" RENAME TO "enum_organization_holidays_holidayType";
    `);

    await queryInterface.sequelize.query(`
      ALTER TABLE "organization_holidays"
      ALTER COLUMN "holidayType" SET DEFAULT 'PUBLIC';
    `);
  },

  down: async (queryInterface) => {
    await queryInterface.sequelize.query(`
      UPDATE "organization_holidays" SET "holidayType" = 'NATIONAL' WHERE "holidayType" = 'GAZETTED';
    `);
    await queryInterface.sequelize.query(`
      UPDATE "organization_holidays" SET "holidayType" = 'FESTIVAL' WHERE "holidayType" = 'PUBLIC';
    `);

    await queryInterface.sequelize.query(`
      CREATE TYPE "enum_organization_holidays_holidayType_old" AS ENUM('NATIONAL', 'COMPANY', 'FESTIVAL', 'OPTIONAL');
    `);

    await queryInterface.sequelize.query(`
      ALTER TABLE "organization_holidays"
      ALTER COLUMN "holidayType" DROP DEFAULT;
    `);

    await queryInterface.sequelize.query(`
      ALTER TABLE "organization_holidays"
      ALTER COLUMN "holidayType" TYPE "enum_organization_holidays_holidayType_old"
      USING "holidayType"::text::"enum_organization_holidays_holidayType_old";
    `);

    await queryInterface.sequelize.query(`
      DROP TYPE "enum_organization_holidays_holidayType";
    `);

    await queryInterface.sequelize.query(`
      ALTER TYPE "enum_organization_holidays_holidayType_old" RENAME TO "enum_organization_holidays_holidayType";
    `);

    await queryInterface.sequelize.query(`
      ALTER TABLE "organization_holidays"
      ALTER COLUMN "holidayType" SET DEFAULT 'COMPANY';
    `);
  },
};
