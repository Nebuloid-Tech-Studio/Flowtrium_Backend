'use strict';
const { randomUUID } = require('crypto');

const DEFAULT_STATUSES = [
  { name: 'Planning', description: 'Initial planning and requirement gathering', color: '#3B82F6', sortOrder: 1, isDefault: true, isCompleted: false },
  { name: 'In Progress', description: 'Actively being worked on', color: '#F97316', sortOrder: 2, isDefault: false, isCompleted: false },
  { name: 'Review', description: 'Under review or quality assurance', color: '#8B5CF6', sortOrder: 3, isDefault: false, isCompleted: false },
  { name: 'On Hold', description: 'Paused or blocked', color: '#EF4444', sortOrder: 4, isDefault: false, isCompleted: false },
  { name: 'Completed', description: 'Work has been completed', color: '#22C55E', sortOrder: 5, isDefault: false, isCompleted: true },
  { name: 'Archived', description: 'No longer active', color: '#6B7280', sortOrder: 6, isDefault: false, isCompleted: false },
];

module.exports = {
  up: async (queryInterface, Sequelize) => {
    console.log('[backfill] Starting migration...');

    const organizations = await queryInterface.sequelize.query(
      'SELECT id FROM organization_settings',
      { type: Sequelize.QueryTypes.SELECT },
    );
    console.log(`[backfill] Organizations found: ${organizations.length}`);

    const now = new Date();
    let totalInserted = 0;

    for (const org of organizations) {
      console.log(`[backfill] Processing organization: ${org.id}`);

      const countResult = await queryInterface.sequelize.query(
        'SELECT COUNT(*)::int AS count FROM project_statuses WHERE "organizationId" = :orgId',
        {
          replacements: { orgId: org.id },
          type: Sequelize.QueryTypes.SELECT,
        },
      );

      const count = parseInt(countResult[0].count, 10);
      console.log(`[backfill] Existing statuses for org ${org.id}: ${count}`);

      if (count > 0) {
        console.log(`[backfill] Skipping org ${org.id} — statuses already exist`);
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
        console.log(`[backfill] Using userId ${createdBy} for org ${org.id}`);
      } else {
        console.log(`[backfill] WARNING: No users found for org ${org.id}, skipping`);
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

      console.log(`[backfill] Inserting ${records.length} statuses for org ${org.id}`);
      await queryInterface.bulkInsert('project_statuses', records);
      totalInserted += records.length;
    }

    console.log(`[backfill] Migration complete. Total statuses inserted: ${totalInserted}`);
  },

  down: async (queryInterface, Sequelize) => {
    const names = DEFAULT_STATUSES.map((s) => s.name);

    const affected = await queryInterface.sequelize.query(
      'SELECT id FROM project_statuses WHERE name IN (:names) AND "updatedBy" IS NULL',
      {
        replacements: { names },
        type: Sequelize.QueryTypes.SELECT,
      },
    );
    const ids = affected.map((r) => r.id);
    console.log(`[backfill down] Found ${ids.length} rows to delete`);

    if (ids.length > 0) {
      const deleted = await queryInterface.bulkDelete('project_statuses', {
        id: { [Sequelize.Op.in]: ids },
      });
      console.log(`[backfill down] Deleted: ${JSON.stringify(deleted)}`);
    }
  },
};
