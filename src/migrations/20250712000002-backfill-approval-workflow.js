'use strict';
const { randomUUID } = require('crypto');

module.exports = {
  up: async (queryInterface, Sequelize) => {
    console.log('[backfill-workflow] Starting migration...');

    const organizations = await queryInterface.sequelize.query(
      'SELECT id FROM organization_settings',
      { type: Sequelize.QueryTypes.SELECT },
    );
    console.log(`[backfill-workflow] Organizations found: ${organizations.length}`);

    const now = new Date();
    let totalInserted = 0;

    for (const org of organizations) {
      console.log(`[backfill-workflow] Processing organization: ${org.id}`);

      const countResult = await queryInterface.sequelize.query(
        'SELECT COUNT(*)::int AS count FROM organization_approval_workflows WHERE "organizationId" = :orgId',
        {
          replacements: { orgId: org.id },
          type: Sequelize.QueryTypes.SELECT,
        },
      );

      const count = parseInt(countResult[0].count, 10);
      console.log(`[backfill-workflow] Existing workflows for org ${org.id}: ${count}`);

      if (count > 0) {
        console.log(`[backfill-workflow] Skipping org ${org.id} — workflow already exists`);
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
        console.log(`[backfill-workflow] Using userId ${createdBy} for org ${org.id}`);
      } else {
        console.log(`[backfill-workflow] WARNING: No users found for org ${org.id}, skipping`);
        continue;
      }

      const record = {
        id: randomUUID(),
        organizationId: org.id,
        approvalRequiredBeforeCompletion: false,
        multiLevelApproval: false,
        managerApprovalRequired: false,
        ownerApprovalRequired: false,
        autoNotifyManager: true,
        autoNotifyAdmin: true,
        createdBy,
        updatedBy: null,
        createdAt: now,
        updatedAt: now,
      };

      console.log(`[backfill-workflow] Inserting workflow for org ${org.id}`);
      await queryInterface.bulkInsert('organization_approval_workflows', [record]);
      totalInserted++;
    }

    console.log(`[backfill-workflow] Migration complete. Total workflows inserted: ${totalInserted}`);
  },

  down: async (queryInterface, Sequelize) => {
    const affected = await queryInterface.sequelize.query(
      `SELECT id FROM organization_approval_workflows
       WHERE "managerApprovalRequired" = false
         AND "autoNotifyAdmin" = true
         AND "updatedBy" IS NULL`,
      { type: Sequelize.QueryTypes.SELECT },
    );
    const ids = affected.map((r) => r.id);
    console.log(`[backfill-workflow down] Found ${ids.length} rows to delete`);

    if (ids.length > 0) {
      const deleted = await queryInterface.bulkDelete('organization_approval_workflows', {
        id: { [Sequelize.Op.in]: ids },
      });
      console.log(`[backfill-workflow down] Deleted: ${JSON.stringify(deleted)}`);
    }
  },
};
