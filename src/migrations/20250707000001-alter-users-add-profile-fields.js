'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const table = await queryInterface.describeTable('users');

    if (!table.firstName) {
      await queryInterface.addColumn('users', 'firstName', {
        type: Sequelize.STRING(100),
        allowNull: true,
      });
    }

    if (!table.lastName) {
      await queryInterface.addColumn('users', 'lastName', {
        type: Sequelize.STRING(100),
        allowNull: true,
      });
    }

    if (!table.skills) {
      await queryInterface.addColumn('users', 'skills', {
        type: Sequelize.JSONB,
        allowNull: true,
      });
    }

    if (!table.createdBy) {
      await queryInterface.addColumn('users', 'createdBy', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

    if (!table.firstName) {
      await queryInterface.sequelize.query(`
        UPDATE users SET
          "firstName" = SPLIT_PART(name, ' ', 1),
          "lastName" = SUBSTRING(name FROM LENGTH(SPLIT_PART(name, ' ', 1)) + 2)
        WHERE "firstName" IS NULL
      `);

      const nullFirstNames = await queryInterface.sequelize.query(
        `SELECT COUNT(*)::int AS count FROM users WHERE "firstName" IS NULL OR "firstName" = ''`,
        { type: queryInterface.sequelize.QueryTypes.SELECT },
      );
      if (Number(nullFirstNames[0].count) > 0) {
        throw new Error(
          `Migration aborted: ${nullFirstNames[0].count} user(s) still have NULL/empty firstName`,
        );
      }

      const nullLastNames = await queryInterface.sequelize.query(
        `SELECT COUNT(*)::int AS count FROM users WHERE "lastName" IS NULL`,
        { type: queryInterface.sequelize.QueryTypes.SELECT },
      );
      if (Number(nullLastNames[0].count) > 0) {
        throw new Error(
          `Migration aborted: ${nullLastNames[0].count} user(s) still have NULL lastName`,
        );
      }

      await queryInterface.sequelize.query(
        `ALTER TABLE "users" ALTER COLUMN "firstName" SET NOT NULL`,
      );

      await queryInterface.sequelize.query(
        `ALTER TABLE "users" ALTER COLUMN "lastName" SET NOT NULL`,
      );
    }

    const constraintsResult = await queryInterface.sequelize.query(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    const existingConstraints = constraintsResult.map(function(r) { return r.conname; });

    if (!existingConstraints.includes('fk_users_created_by')) {
      await queryInterface.addConstraint('users', {
        fields: ['createdBy'],
        type: 'foreign key',
        name: 'fk_users_created_by',
        references: {
          table: 'users',
          field: 'id',
        },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      });
    }
  },

  down: async (queryInterface) => {
    await queryInterface.removeConstraint('users', 'fk_users_created_by').catch(() => {});
    await queryInterface.removeColumn('users', 'createdBy');
    await queryInterface.removeColumn('users', 'skills');
    await queryInterface.removeColumn('users', 'lastName');
    await queryInterface.removeColumn('users', 'firstName');
  },
};
