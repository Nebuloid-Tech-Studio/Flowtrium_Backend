'use strict';
const { randomUUID } = require('crypto');

const DEFAULT_STATUSES = [
  { name: 'Pending', description: 'Task has been created and is awaiting work', color: '#6B7280', sortOrder: 1, isDefault: true, isCompleted: false },
  { name: 'In Progress', description: 'Task is actively being worked on', color: '#F97316', sortOrder: 2, isDefault: false, isCompleted: false },
  { name: 'Under Review', description: 'Task is awaiting review or approval', color: '#8B5CF6', sortOrder: 3, isDefault: false, isCompleted: false },
  { name: 'Revision Required', description: 'Task requires revisions before it can be completed', color: '#EF4444', sortOrder: 4, isDefault: false, isCompleted: false },
  { name: 'Completed', description: 'Task has been completed', color: '#22C55E', sortOrder: 5, isDefault: false, isCompleted: true },
];

module.exports = {
  up: async (queryInterface, Sequelize) => {
    console.log('[backfill] Starting task status backfill...');

    const organizations = await queryInterface.sequelize.query(
      'SELECT id FROM organization_settings',
      { type: Sequelize.QueryTypes.SELECT },
    );
    console.log(`[backfill] Organizations found: ${organizations.length}`);

    const now = new Date();
    let totalInserted = 0;
    let skipped = 0;

    for (const org of organizations) {
      const countResult = await queryInterface.sequelize.query(
        'SELECT COUNT(*)::int AS count FROM task_statuses WHERE "organizationId" = :orgId',
        {
          replacements: { orgId: org.id },
          type: Sequelize.QueryTypes.SELECT,
        },
      );

      const count = parseInt(countResult[0].count, 10);
      console.log(`[backfill] Existing task statuses for org ${org.id}: ${count}`);

      if (count > 0) {
        console.log(`[backfill] Skipping org ${org.id} — task statuses already exist`);
        skipped += 1;
        continue;
      }

      const userResult = await queryInterface.sequelize.query(
        'SELECT id FROM users WHERE "organizationId" = :orgId ORDER BY id ASC LIMIT 1',
        {
          replacements: { orgId: org.id },
          type: Sequelize.QueryTypes.SELECT,
        },
      );

      let createdBy;
      if (userResult.length > 0) {
        createdBy = userResult[0].id;
      } else {
        console.log(`[backfill] WARNING: No users found for org ${org.id}, skipping`);
        skipped += 1;
        continue;
      }

      const records = DEFAULT_STATUSES.map((s) => ({
        id: randomUUID(),
        organizationId: org.id,
        name: s.name,
        description: s.description,
        color: s.color,
        sortOrder: s.sortOrder,
        isDefault: s.isDefault,
        isCompleted: s.isCompleted,
        isArchived: false,
        createdBy,
        updatedBy: null,
        createdAt: now,
        updatedAt: now,
      }));

      await queryInterface.bulkInsert('task_statuses', records);
      totalInserted += records.length;
      console.log(`[backfill] Inserted ${records.length} task statuses for org ${org.id}`);
    }

    console.log(`[backfill] Task status backfill complete. Inserted: ${totalInserted}, Skipped: ${skipped}`);
  },

  down: async (queryInterface, Sequelize) => {
    const names = DEFAULT_STATUSES.map((s) => s.name);

    const affected = await queryInterface.sequelize.query(
      'SELECT id FROM task_statuses WHERE name IN (:names) AND "updatedBy" IS NULL',
      {
        replacements: { names },
        type: Sequelize.QueryTypes.SELECT,
      },
    );
    const ids = affected.map((r) => r.id);
    console.log(`[backfill down] Found ${ids.length} rows to delete`);

    if (ids.length > 0) {
      await queryInterface.bulkDelete('task_statuses', {
        id: { [Sequelize.Op.in]: ids },
      });
    }
  },
};
