'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tasksTable = await queryInterface.describeTable('tasks');

    if (!tasksTable.parentTaskId) {
      await queryInterface.addColumn('tasks', 'parentTaskId', {
        type: Sequelize.UUID,
        allowNull: true,
      });
      await queryInterface.addConstraint('tasks', {
        type: 'foreign key',
        fields: ['parentTaskId'],
        references: { table: 'tasks', field: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
        name: 'tasks_parent_task_id_fk',
      });
    }

    if (!tasksTable.taskType) {
      await queryInterface.addColumn('tasks', 'taskType', {
        type: Sequelize.ENUM('TASK', 'SUBTASK'),
        allowNull: false,
        defaultValue: 'TASK',
      });
    }

    if (!tasksTable.sortOrder) {
      await queryInterface.addColumn('tasks', 'sortOrder', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

    const subtable = await queryInterface.tableExists('task_subtasks');
    if (subtable) {
      const [subtasks] = await queryInterface.sequelize.query(
        `SELECT s.id, s."taskId", s.title, s.completed, s."sortOrder", s."createdAt", s."updatedAt",
                p."organizationId", p."projectId", p."departmentId", p."createdBy", p."updatedBy", p."statusId" AS "parentStatusId"
         FROM "task_subtasks" s
         JOIN "tasks" p ON p.id = s."taskId"`,
      );

      const orgIds = [...new Set(subtasks.map((s) => s.organizationId))];
      const completedStatusByOrg = new Map();
      const defaultStatusByOrg = new Map();
      for (const orgId of orgIds) {
        const [completedRows] = await queryInterface.sequelize.query(
          `SELECT id FROM "task_statuses" WHERE "organizationId" = $1 AND "isCompleted" = true ORDER BY "sortOrder" ASC LIMIT 1`,
          { bind: [orgId] },
        );
        if (completedRows.length > 0) {
          completedStatusByOrg.set(orgId, completedRows[0].id);
        }
        const [defaultRows] = await queryInterface.sequelize.query(
          `SELECT id FROM "task_statuses" WHERE "organizationId" = $1 AND "isDefault" = true ORDER BY "sortOrder" ASC LIMIT 1`,
          { bind: [orgId] },
        );
        if (defaultRows.length > 0) {
          defaultStatusByOrg.set(orgId, defaultRows[0].id);
        }
      }

      if (subtasks.length > 0) {
        const insertRows = subtasks.map((s) => {
          const completedStatus = completedStatusByOrg.get(s.organizationId);
          const defaultStatus = defaultStatusByOrg.get(s.organizationId);
          const statusId =
            (s.completed && completedStatus) || defaultStatus || s.parentStatusId || null;
          return {
            id: s.id,
            organizationId: s.organizationId,
            projectId: s.projectId,
            departmentId: s.departmentId ?? null,
            parentTaskId: s.taskId,
            taskType: 'SUBTASK',
            title: s.title,
            description: null,
            priority: 'MEDIUM',
            statusId: statusId ?? null,
            progress: s.completed ? 100 : 0,
            deadline: null,
            estimatedHours: null,
            actualHours: null,
            sortOrder: s.sortOrder ?? 0,
            assigneeId: null,
            createdBy: s.createdBy,
            updatedBy: s.updatedBy ?? null,
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
          };
        });

        await queryInterface.bulkInsert('tasks', insertRows);
      }

      await queryInterface.dropTable('task_subtasks');
    }

    await queryInterface.addIndex('tasks', ['parentTaskId'], {
      name: 'tasks_parent_task_id_index',
    });

    await queryInterface.addIndex('tasks', ['taskType'], {
      name: 'tasks_task_type_index',
    });

    await queryInterface.addIndex('tasks', ['sortOrder'], {
      name: 'tasks_sort_order_index',
    });
  },

  down: async (queryInterface, Sequelize) => {
    const subtable = await queryInterface.tableExists('task_subtasks');
    if (!subtable) {
      await queryInterface.createTable('task_subtasks', {
        id: {
          type: Sequelize.UUID,
          primaryKey: true,
          defaultValue: Sequelize.UUIDV4,
          allowNull: false,
        },
        taskId: {
          type: Sequelize.UUID,
          allowNull: false,
        },
        title: {
          type: Sequelize.STRING(255),
          allowNull: false,
        },
        completed: {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: false,
        },
        sortOrder: {
          type: Sequelize.INTEGER,
          allowNull: false,
          defaultValue: 0,
        },
        createdAt: {
          type: Sequelize.DATE,
          allowNull: false,
        },
        updatedAt: {
          type: Sequelize.DATE,
          allowNull: false,
        },
      });
    }

    const [subtasks] = await queryInterface.sequelize.query(
      `SELECT id, "organizationId", "parentTaskId", title, "sortOrder", "createdAt", "updatedAt", "statusId"
       FROM "tasks" WHERE "taskType" = 'SUBTASK'`,
    );

    if (subtasks.length > 0) {
      const orgIds = [...new Set(subtasks.map((s) => s.organizationId))];
      const completedStatusByOrg = new Map();
      for (const orgId of orgIds) {
        const [rows] = await queryInterface.sequelize.query(
          `SELECT id FROM "task_statuses" WHERE "organizationId" = $1 AND "isCompleted" = true ORDER BY "sortOrder" ASC LIMIT 1`,
          { bind: [orgId] },
        );
        if (rows.length > 0) {
          completedStatusByOrg.set(orgId, rows[0].id);
        }
      }

      await queryInterface.bulkInsert(
        'task_subtasks',
        subtasks.map((s) => ({
          id: s.id,
          taskId: s.parentTaskId,
          title: s.title,
          completed: s.statusId === completedStatusByOrg.get(s.organizationId),
          sortOrder: s.sortOrder ?? 0,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
        })),
      );
    }

    await queryInterface.removeConstraint('tasks', 'tasks_parent_task_id_fk').catch(() => {});
    await queryInterface.removeColumn('tasks', 'parentTaskId');
    await queryInterface.removeColumn('tasks', 'sortOrder');
    await queryInterface.removeColumn('tasks', 'taskType');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_tasks_taskType";');
  },
};
