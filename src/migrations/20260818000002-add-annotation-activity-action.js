'use strict';

module.exports = {
  up: async (queryInterface) => {
    const TYPE_NAME = 'enum_task_activity_logs_action';
    const [rows] = await queryInterface.sequelize.query(
      `SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = '${TYPE_NAME}'`
    );
    const existing = new Set(rows.map((r) => r.enumlabel));

    if (!existing.has('DELIVERABLE_ANNOTATION_CREATED')) {
      await queryInterface.sequelize.query(
        `ALTER TYPE "${TYPE_NAME}" ADD VALUE IF NOT EXISTS 'DELIVERABLE_ANNOTATION_CREATED';`
      );
    }
  },

  down: async () => {
    // PostgreSQL does not support removing values from an enum type.
  },
};