import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

export type DeletionRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

/** The project manager asks the Owner to delete a project. Only the Owner decides. */
@Table({
  tableName: 'project_deletion_requests',
  timestamps: true,
})
export class ProjectDeletionRequest extends Model {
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

  @Column({ type: DataType.STRING(255), allowNull: false })
  projectName!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  requestedBy!: number;

  @Column({ type: DataType.STRING(20), allowNull: false, defaultValue: 'PENDING' })
  status!: DeletionRequestStatus;

  @Column({ type: DataType.INTEGER, allowNull: true })
  decidedBy!: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  decidedAt!: Date | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
