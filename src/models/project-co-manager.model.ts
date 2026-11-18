import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/**
 * A Manager given a share of running one project. Each permission is switched on separately by the
 * project manager or the Owner. Co-managers never become the project manager and cannot add co-managers.
 */
@Table({
  tableName: 'project_co_managers',
  timestamps: true,
})
export class ProjectCoManager extends Model {
  @Column({
    type: DataType.UUID,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  projectId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  @Column({ type: DataType.INTEGER, allowNull: true })
  grantedBy!: number | null;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  canCreateTasks!: boolean;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  canEditTasks!: boolean;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  canSubmitWork!: boolean;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  canApproveWork!: boolean;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  canAddEmployees!: boolean;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  canManageSubtasks!: boolean;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
