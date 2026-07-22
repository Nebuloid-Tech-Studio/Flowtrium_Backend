'use strict';
const { randomUUID } = require('crypto');

module.exports = {
  up: async (queryInterface, Sequelize) => {
    console.log('[backfill-project-defaults] Starting migration...');

    const organizations = await queryInterface.sequelize.query(
      'SELECT id FROM organization_settings',
      { type: Sequelize.QueryTypes.SELECT },
    );
    console.log(`[backfill-project-defaults] Organizations found: ${organizations.length}`);

    const now = new Date();
    let totalInserted = 0;

    for (const org of organizations) {
      console.log(`[backfill-project-defaults] Processing organization: ${org.id}`);

      const countResult = await queryInterface.sequelize.query(
        'SELECT COUNT(*)::int AS count FROM organization_project_defaults WHERE "organizationId" = :orgId',
        {
          replacements: { orgId: org.id },
          type: Sequelize.QueryTypes.SELECT,
        },
      );

      const count = parseInt(countResult[0].count, 10);
      console.log(`[backfill-project-defaults] Existing defaults for org ${org.id}: ${count}`);

      if (count > 0) {
        console.log(`[backfill-project-defaults] Skipping org ${org.id} — defaults already exist`);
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
        console.log(`[backfill-project-defaults] Using userId ${createdBy} for org ${org.id}`);
      } else {
        console.log(`[backfill-project-defaults] WARNING: No users found for org ${org.id}, skipping`);
        continue;
      }

      const record = {
        id: randomUUID(),
        organizationId: org.id,
        defaultPriority: 'MEDIUM',
        defaultProjectManagerId: createdBy,
        defaultDepartmentId: null,
        defaultVisibility: 'PRIVATE',
        allowMemberInvite: true,
        allowFileSharing: true,
        autoAssignProjectManager: true,
        inheritApprovalWorkflow: true,
        inheritWorkingSchedule: true,
        inheritProjectStatuses: true,
        createdBy,
        updatedBy: null,
        createdAt: now,
        updatedAt: now,
      };

      console.log(`[backfill-project-defaults] Inserting defaults for org ${org.id}`);
      await queryInterface.bulkInsert('organization_project_defaults', [record]);
      totalInserted++;
    }

    console.log(`[backfill-project-defaults] Migration complete. Total records inserted: ${totalInserted}`);
  },

  down: async (queryInterface, Sequelize) => {
    const affected = await queryInterface.sequelize.query(
      `SELECT id FROM organization_project_defaults
       WHERE "autoAssignProjectManager" = true
         AND "inheritApprovalWorkflow" = true
         AND "inheritWorkingSchedule" = true
         AND "inheritProjectStatuses" = true
         AND "updatedBy" IS NULL`,
      { type: Sequelize.QueryTypes.SELECT },
    );
    const ids = affected.map((r) => r.id);
    console.log(`[backfill-project-defaults down] Found ${ids.length} rows to delete`);

    if (ids.length > 0) {
      const deleted = await queryInterface.bulkDelete('organization_project_defaults', {
        id: { [Sequelize.Op.in]: ids },
      });
      console.log(`[backfill-project-defaults down] Deleted: ${JSON.stringify(deleted)}`);
    }
  },
};
