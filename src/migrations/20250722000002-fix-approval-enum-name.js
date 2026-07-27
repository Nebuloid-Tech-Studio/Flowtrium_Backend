'use strict';

module.exports = {
  up: async (queryInterface) => {
    // Sequelize generates ENUM type names from column names (camelCase).
    // The original projects migration created "enum_projects_approval_state"
    // (snake_case), but the model expects "enum_projects_approvalState".
    // A previous failed sync may have already created the camelCase type
    // (unused), so we drop it first, then rename the real one.
    await queryInterface.sequelize.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_projects_approvalState') THEN
          DROP TYPE "enum_projects_approvalState";
        END IF;
      END
      $$;
    `);

    await queryInterface.sequelize.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_projects_approval_state') THEN
          ALTER TYPE "enum_projects_approval_state" RENAME TO "enum_projects_approvalState";
        END IF;
      END
      $$;
    `);
  },

  down: async (queryInterface) => {
    await queryInterface.sequelize.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_projects_approvalState') THEN
          ALTER TYPE "enum_projects_approvalState" RENAME TO "enum_projects_approval_state";
        END IF;
      END
      $$;
    `);
  },
};
