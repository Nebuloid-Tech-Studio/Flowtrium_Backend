'use strict';

module.exports = {
  up: async (queryInterface) => {
    const tableExists = await queryInterface.tableExists('task_statuses');
    if (!tableExists) {
      return;
    }

    // Normalize any existing duplicate defaults: keep the lowest sortOrder
    // (earliest createdAt as tiebreaker) as the default, demote the rest.
    await queryInterface.sequelize.query(`
      UPDATE task_statuses
      SET "isDefault" = false
      WHERE id IN (
        SELECT id FROM (
          SELECT id,
                 ROW_NUMBER() OVER (
                   PARTITION BY "organizationId"
                   ORDER BY "sortOrder" ASC, "createdAt" ASC
                 ) AS rn
          FROM task_statuses
          WHERE "isDefault" = true
        ) ranked
        WHERE rn > 1
      )
    `);

    // Enforce exactly one default status per organization at the DB level.
    await queryInterface.sequelize.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS task_statuses_organization_id_default_unique
      ON task_statuses ("organizationId")
      WHERE "isDefault" = true
    `);
  },

  down: async (queryInterface) => {
    await queryInterface.sequelize.query(
      'DROP INDEX IF EXISTS task_statuses_organization_id_default_unique',
    );
  },
};
