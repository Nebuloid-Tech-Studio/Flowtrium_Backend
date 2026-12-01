import { Table, Column, Model, DataType, CreatedAt, UpdatedAt, ForeignKey } from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { Task } from './task.model';
import { TaskDeliverable } from './task-deliverable.model';
import { TaskDeliverableVersion } from './task-deliverable-version.model';

/**
 * Links a revision subtask to the design version whose rejection or change request it answers. One revision per version
 * (the unique index), so repeated clicks and concurrent requests cannot create two for the same feedback round. A new
 * version that is rejected again gets its own revision. subtaskId is empty only while a creation is in progress.
 *
 * New table: created by sequelize.sync() when the backend starts (see config/database.ts). No existing table changes.
 */
@Table({
  tableName: 'design_revision_subtasks',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['deliverableId', 'versionId'], name: 'design_revision_subtasks_version_unique' },
    { fields: ['organizationId'], name: 'design_revision_subtasks_organization_id_index' },
    { fields: ['subtaskId'], name: 'design_revision_subtasks_subtask_id_index' },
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
  })
  taskId!: string;

  @ForeignKey(() => TaskDeliverable)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  deliverableId!: string;

  @ForeignKey(() => TaskDeliverableVersion)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  versionId!: string;

  /** The revision subtask. Null only while its creation is in progress. */
  @ForeignKey(() => Task)
  @Column({
    type: DataType.UUID,
    allowNull: true,
  })
  subtaskId!: string | null;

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
