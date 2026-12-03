import { Table, Column, Model, DataType, CreatedAt, UpdatedAt, ForeignKey } from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { Task } from './task.model';
import { TaskDeliverable } from './task-deliverable.model';
import { TaskDeliverableVersion } from './task-deliverable-version.model';

/**
 * No longer written: a revision now reopens the existing work (services/task-revision.service). Earlier links are kept.
 *
 * Links a revision subtask to the design version whose rejection or change request it answers. Several revision subtasks
 * may answer the same version (one review can ask different people for different changes). Each creation request carries
 * a client-made idempotency key; a retry with the same key finds this row and creates nothing. The subtask and this link are
 * created in one transaction, so there is never a link without its subtask, or a subtask without its link.
 *
 * New table, created by sequelize.sync() on backend start (config/database.ts). Not yet deployed to production.
 * Deletion: removing the parent task, the design, the version or the subtask removes the link (ON DELETE CASCADE). The
 * version and its feedback are never removed by this table.
 */
@Table({
  tableName: 'design_revision_subtasks',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['deliverableId', 'idempotencyKey'], name: 'design_revision_subtasks_request_unique' },
    { fields: ['versionId'], name: 'design_revision_subtasks_version_id_index' },
    { fields: ['taskId'], name: 'design_revision_subtasks_task_id_index' },
    { fields: ['organizationId'], name: 'design_revision_subtasks_organization_id_index' },
    { unique: true, fields: ['subtaskId'], name: 'design_revision_subtasks_subtask_unique' },
  ],
})
export class DesignRevisionSubtask extends Model {
  @Column({
    type: DataType.UUID,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  organizationId!: string;

  /** The parent task the design belongs to. */
  @ForeignKey(() => Task)
  @Column({
    type: DataType.UUID,
    allowNull: false,
    references: { model: 'tasks', key: 'id' },
    onDelete: 'CASCADE',
  })
  taskId!: string;

  @ForeignKey(() => TaskDeliverable)
  @Column({
    type: DataType.UUID,
    allowNull: false,
    references: { model: 'task_deliverables', key: 'id' },
    onDelete: 'CASCADE',
  })
  deliverableId!: string;

  /** The design version whose decision this revision answers (the feedback round). */
  @ForeignKey(() => TaskDeliverableVersion)
  @Column({
    type: DataType.UUID,
    allowNull: false,
    references: { model: 'task_deliverable_versions', key: 'id' },
    onDelete: 'CASCADE',
  })
  versionId!: string;

  /** The revision subtask itself. Set in the same transaction that creates the link. */
  @ForeignKey(() => Task)
  @Column({
    type: DataType.UUID,
    allowNull: false,
    references: { model: 'tasks', key: 'id' },
    onDelete: 'CASCADE',
  })
  subtaskId!: string;

  /** The client's key for one creation request. Unique per design, so a retry cannot create a second subtask. */
  @Column({
    type: DataType.STRING(64),
    allowNull: false,
  })
  idempotencyKey!: string;

  /** Who asked for the revision. A plain value, not a foreign key: removing a user never removes this history. */
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  createdBy!: number;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
