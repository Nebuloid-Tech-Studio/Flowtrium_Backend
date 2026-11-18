import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/**
 * A subtask's approved design copied into its parent task. The copy is a normal deliverable on the
 * parent (so it shows in the parent's Design Previews); this row remembers where it came from.
 */
@Table({
  tableName: 'task_integrations',
  timestamps: true,
})
export class TaskIntegration extends Model {
  @Column({
    type: DataType.UUID,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  parentTaskId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  subtaskId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  sourceVersionId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  deliverableId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  integratedBy!: number;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
