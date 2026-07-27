'use strict';

const TABLE = 'projects';
const PRIORITY_ENUM = 'enum_projects_priority';
const VISIBILITY_ENUM = 'enum_projects_visibility';
const APPROVAL_ENUM = 'enum_projects_approvalState';

async function enumExists(qi, name) {
  const [rows] = await qi.sequelize.query(
    `SELECT EXISTS(SELECT 1 FROM pg_type WHERE typname = '${name}') AS exists;`
  );
  return rows[0].exists;
}

async function columnExists(qi, column) {
  const [rows] = await qi.sequelize.query(
    `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name = '${TABLE}' AND column_name = '${column}') AS exists;`
  );
  return rows[0].exists;
}

async function constraintExists(qi, name) {
  const [rows] = await qi.sequelize.query(
    `SELECT EXISTS(SELECT 1 FROM information_schema.table_constraints WHERE table_name = '${TABLE}' AND constraint_name = '${name}') AS exists;`
  );
  return rows[0].exists;
}

async function indexExists(qi, name) {
  const [rows] = await qi.sequelize.query(
    `SELECT EXISTS(SELECT 1 FROM pg_indexes WHERE tablename = '${TABLE}' AND indexname = '${name}') AS exists;`
  );
  return rows[0].exists;
}

async function columnNullable(qi, column) {
  const [rows] = await qi.sequelize.query(
    `SELECT is_nullable FROM information_schema.columns WHERE table_name = '${TABLE}' AND column_name = '${column}';`
  );
  return rows.length === 0 || rows[0].is_nullable === 'YES';
}

async function addColumnIfMissing(qi, column, definition) {
  if (!(await columnExists(qi, column))) {
    await qi.addColumn(TABLE, column, definition);
  }
}

async function changeColumnIfNullable(qi, column, definition) {
  if (await columnNullable(qi, column)) {
    await qi.changeColumn(TABLE, column, definition);
  }
}

async function addConstraintIfMissing(qi, opts) {
  if (!(await constraintExists(qi, opts.name))) {
    await qi.addConstraint(TABLE, opts);
  }
}

async function addIndexIfMissing(qi, fields, opts) {
  if (!(await indexExists(qi, opts.name))) {
    await qi.addIndex(TABLE, fields, opts);
  }
}

async function ensureEnum(qi, name, values) {
  if (!(await enumExists(qi, name))) {
    await qi.sequelize.query(`CREATE TYPE "${name}" AS ENUM (${values.map(v => `'${v}'`).join(', ')});`);
  }
}

module.exports = {
  up: async (queryInterface, Sequelize) => {
    // ── Phase 1: ENUM types ──────────────────────────────────────────
    await queryInterface.sequelize.query(
      `ALTER TYPE "${PRIORITY_ENUM}" ADD VALUE IF NOT EXISTS 'URGENT';`
    );

    await ensureEnum(queryInterface, VISIBILITY_ENUM, ['PRIVATE', 'TEAM', 'ORGANIZATION']);

    // Rename legacy snake_case type if migration ran previously with the wrong name
    await queryInterface.sequelize.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_projects_approval_state') THEN
          ALTER TYPE "enum_projects_approval_state" RENAME TO "${APPROVAL_ENUM}";
        END IF;
      END
      $$;
    `);
    await ensureEnum(queryInterface, APPROVAL_ENUM, ['PENDING', 'APPROVED', 'REJECTED', 'NOT_REQUIRED']);

    // ── Phase 2: Add new columns (nullable for backfill) ─────────────
    await addColumnIfMissing(queryInterface, 'organizationId', { type: Sequelize.UUID, allowNull: true });
    await addColumnIfMissing(queryInterface, 'projectCode', { type: Sequelize.STRING(50), allowNull: true });
    await addColumnIfMissing(queryInterface, 'visibility', { type: VISIBILITY_ENUM, allowNull: true });
    await addColumnIfMissing(queryInterface, 'statusId', { type: Sequelize.UUID, allowNull: true });
    await addColumnIfMissing(queryInterface, 'ownerId', { type: Sequelize.INTEGER, allowNull: true });
    await addColumnIfMissing(queryInterface, 'departmentId', { type: Sequelize.INTEGER, allowNull: true });
    await addColumnIfMissing(queryInterface, 'templateId', { type: Sequelize.UUID, allowNull: true });
    await addColumnIfMissing(queryInterface, 'endDate', { type: Sequelize.DATEONLY, allowNull: true });
    await addColumnIfMissing(queryInterface, 'estimatedDuration', { type: Sequelize.INTEGER, allowNull: true });
    await addColumnIfMissing(queryInterface, 'actualCompletionDate', { type: Sequelize.DATEONLY, allowNull: true });
    await addColumnIfMissing(queryInterface, 'progress', { type: Sequelize.INTEGER, allowNull: true });
    await addColumnIfMissing(queryInterface, 'approvalState', { type: APPROVAL_ENUM, allowNull: true });
    await addColumnIfMissing(queryInterface, 'archivedAt', { type: Sequelize.DATE, allowNull: true });
    await addColumnIfMissing(queryInterface, 'archivedBy', { type: Sequelize.INTEGER, allowNull: true });
    await addColumnIfMissing(queryInterface, 'updatedBy', { type: Sequelize.INTEGER, allowNull: true });
    await addColumnIfMissing(queryInterface, 'deletedAt', { type: Sequelize.DATE, allowNull: true });

    // ── Phase 3: Backfill data (idempotent — WHERE ... IS NULL) ─────
    await queryInterface.sequelize.query(`
      UPDATE "${TABLE}"
      SET "organizationId" = COALESCE(
        (SELECT u."organizationId" FROM "users" u WHERE u."id" = "${TABLE}"."createdBy"),
        (SELECT "id" FROM "organization_settings" ORDER BY "createdAt" ASC LIMIT 1)
      )
      WHERE "organizationId" IS NULL;
    `);

    await queryInterface.sequelize.query(`
      UPDATE "${TABLE}"
      SET "projectCode" = 'PRJ-' || LEFT("id"::text, 8)
      WHERE "projectCode" IS NULL;
    `);

    await queryInterface.sequelize.query(`
      UPDATE "${TABLE}"
      SET "statusId" = (
        SELECT COALESCE(
          (SELECT ps2."id" FROM "project_statuses" ps2
           WHERE ps2."organizationId" = "${TABLE}"."organizationId" AND ps2."isDefault" = true LIMIT 1),
          (SELECT ps3."id" FROM "project_statuses" ps3
           WHERE ps3."organizationId" = "${TABLE}"."organizationId" ORDER BY ps3."sortOrder" ASC LIMIT 1),
          (SELECT ps4."id" FROM "project_statuses" ps4 LIMIT 1)
        )
      )
      WHERE "statusId" IS NULL;
    `);

    await queryInterface.sequelize.query(`
      UPDATE "${TABLE}"
      SET "ownerId" = COALESCE("managerId", "createdBy")
      WHERE "ownerId" IS NULL;
    `);

    await queryInterface.sequelize.query(`
      UPDATE "${TABLE}"
      SET "endDate" = "deadline"
      WHERE "endDate" IS NULL AND "deadline" IS NOT NULL;
    `);

    await queryInterface.sequelize.query(`
      UPDATE "${TABLE}" SET "progress" = 0 WHERE "progress" IS NULL;
    `);
    await queryInterface.sequelize.query(`
      UPDATE "${TABLE}" SET "approvalState" = 'NOT_REQUIRED' WHERE "approvalState" IS NULL;
    `);
    await queryInterface.sequelize.query(`
      UPDATE "${TABLE}" SET "visibility" = 'PRIVATE' WHERE "visibility" IS NULL;
    `);

    // ── Phase 4: Set NOT NULL constraints ────────────────────────────
    await changeColumnIfNullable(queryInterface, 'organizationId', { type: Sequelize.UUID, allowNull: false });
    await changeColumnIfNullable(queryInterface, 'projectCode', { type: Sequelize.STRING(50), allowNull: false });
    await changeColumnIfNullable(queryInterface, 'visibility', { type: VISIBILITY_ENUM, allowNull: false, defaultValue: 'PRIVATE' });
    await changeColumnIfNullable(queryInterface, 'statusId', { type: Sequelize.UUID, allowNull: false });
    await changeColumnIfNullable(queryInterface, 'ownerId', { type: Sequelize.INTEGER, allowNull: false });
    await changeColumnIfNullable(queryInterface, 'progress', { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 });
    await changeColumnIfNullable(queryInterface, 'approvalState', { type: APPROVAL_ENUM, allowNull: false, defaultValue: 'NOT_REQUIRED' });

    // ── Phase 5: Foreign keys ────────────────────────────────────────
    await addConstraintIfMissing(queryInterface, {
      fields: ['organizationId'],
      type: 'foreign key',
      name: 'fk_projects_organization',
      references: { table: 'organization_settings', field: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    });
    await addConstraintIfMissing(queryInterface, {
      fields: ['statusId'],
      type: 'foreign key',
      name: 'fk_projects_status',
      references: { table: 'project_statuses', field: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    });
    await addConstraintIfMissing(queryInterface, {
      fields: ['ownerId'],
      type: 'foreign key',
      name: 'fk_projects_owner',
      references: { table: 'users', field: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    });
    await addConstraintIfMissing(queryInterface, {
      fields: ['departmentId'],
      type: 'foreign key',
      name: 'fk_projects_department',
      references: { table: 'departments', field: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });
    await addConstraintIfMissing(queryInterface, {
      fields: ['templateId'],
      type: 'foreign key',
      name: 'fk_projects_template',
      references: { table: 'project_templates', field: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });
    await addConstraintIfMissing(queryInterface, {
      fields: ['archivedBy'],
      type: 'foreign key',
      name: 'fk_projects_archived_by',
      references: { table: 'users', field: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });
    await addConstraintIfMissing(queryInterface, {
      fields: ['updatedBy'],
      type: 'foreign key',
      name: 'fk_projects_updated_by',
      references: { table: 'users', field: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });

    // ── Phase 6: Indexes ─────────────────────────────────────────────
    await addIndexIfMissing(queryInterface, ['organizationId', 'projectCode'], { unique: true, name: 'idx_projects_org_code' });
    await addIndexIfMissing(queryInterface, ['statusId'], { name: 'idx_projects_status' });
    await addIndexIfMissing(queryInterface, ['ownerId'], { name: 'idx_projects_owner' });
    await addIndexIfMissing(queryInterface, ['managerId'], { name: 'idx_projects_manager' });
    await addIndexIfMissing(queryInterface, ['departmentId'], { name: 'idx_projects_department' });
    await addIndexIfMissing(queryInterface, ['archivedAt'], { name: 'idx_projects_archived' });
    await addIndexIfMissing(queryInterface, ['deletedAt'], { name: 'idx_projects_deleted' });
  },

  down: async (queryInterface, Sequelize) => {
    // Reverse Phase 6: Drop indexes
    await queryInterface.removeIndex(TABLE, 'idx_projects_org_code');
    await queryInterface.removeIndex(TABLE, 'idx_projects_status');
    await queryInterface.removeIndex(TABLE, 'idx_projects_owner');
    await queryInterface.removeIndex(TABLE, 'idx_projects_manager');
    await queryInterface.removeIndex(TABLE, 'idx_projects_department');
    await queryInterface.removeIndex(TABLE, 'idx_projects_archived');
    await queryInterface.removeIndex(TABLE, 'idx_projects_deleted');

    // Reverse Phase 5: Drop foreign keys
    await queryInterface.removeConstraint(TABLE, 'fk_projects_organization');
    await queryInterface.removeConstraint(TABLE, 'fk_projects_status');
    await queryInterface.removeConstraint(TABLE, 'fk_projects_owner');
    await queryInterface.removeConstraint(TABLE, 'fk_projects_department');
    await queryInterface.removeConstraint(TABLE, 'fk_projects_template');
    await queryInterface.removeConstraint(TABLE, 'fk_projects_archived_by');
    await queryInterface.removeConstraint(TABLE, 'fk_projects_updated_by');

    // Reverse Phase 2+4: Drop new columns
    await queryInterface.removeColumn(TABLE, 'organizationId');
    await queryInterface.removeColumn(TABLE, 'projectCode');
    await queryInterface.removeColumn(TABLE, 'visibility');
    await queryInterface.removeColumn(TABLE, 'statusId');
    await queryInterface.removeColumn(TABLE, 'ownerId');
    await queryInterface.removeColumn(TABLE, 'departmentId');
    await queryInterface.removeColumn(TABLE, 'templateId');
    await queryInterface.removeColumn(TABLE, 'endDate');
    await queryInterface.removeColumn(TABLE, 'estimatedDuration');
    await queryInterface.removeColumn(TABLE, 'actualCompletionDate');
    await queryInterface.removeColumn(TABLE, 'progress');
    await queryInterface.removeColumn(TABLE, 'approvalState');
    await queryInterface.removeColumn(TABLE, 'archivedAt');
    await queryInterface.removeColumn(TABLE, 'archivedBy');
    await queryInterface.removeColumn(TABLE, 'updatedBy');
    await queryInterface.removeColumn(TABLE, 'deletedAt');

    // Reverse Phase 1: Drop ENUM types (skip priority — PG cannot remove values)
    await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "${VISIBILITY_ENUM}";`);
    await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "${APPROVAL_ENUM}";`);
  },
};
