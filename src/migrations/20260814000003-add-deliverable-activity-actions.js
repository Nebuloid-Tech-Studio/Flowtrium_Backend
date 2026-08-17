'use strict';

const DELIVERABLE_ACTIONS = [
  'DELIVERABLE_UPLOADED',
  'DELIVERABLE_SUBMITTED',
  'DELIVERABLE_APPROVED',
  'DELIVERABLE_REJECTED',
  'DELIVERABLE_CHANGES_REQUESTED',
];

const TYPE_NAME = 'enum_task_activity_logs_action';

module.exports = {
  up: async (queryInterface) => {
    const [rows] = await queryInterface.sequelize.query(
      `SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = '${TYPE_NAME}'`
    );
    const existing = new Set(rows.map((r) => r.enumlabel));

    for (const action of DELIVERABLE_ACTIONS) {
      if (!existing.has(action)) {
        await queryInterface.sequelize.query(
          `ALTER TYPE "${TYPE_NAME}" ADD VALUE IF NOT EXISTS '${action}';`
        );
      }
    }
  },

  down: async () => {
    // PostgreSQL does not support removing values from an enum type. The added
    // values are additive and harmless to existing data, so the rollback is a no-op.
  },
};
