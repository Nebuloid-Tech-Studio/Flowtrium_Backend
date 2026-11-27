import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/**
 * Records what the retention cleanup did with a design version's stored file. The version row itself is never changed or
 * removed. Only a DELETED row means the file is gone; FAILED is retried by a later run. No foreign keys: the record is
 * an audit entry. See migrations/add-design-file-expirations.sql.
 */
@Table({
  tableName: 'design_file_expirations',
  timestamps: true,
  indexes: [
    { fields: ['versionId'], unique: true, name: 'design_file_expirations_version_unique' },
    { fields: ['organizationId'], name: 'design_file_expirations_organization_id_index' },
  ],
})
export class DesignFileExpiration extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  versionId!: string;

  /** PRIVATE, LOCAL or DRIVE. */
  @Column({ type: DataType.STRING(16), allowNull: false })
  storageKind!: string;

  @Column({ type: DataType.STRING(500), allowNull: false })
  storageKey!: string;

  @Column({ type: DataType.INTEGER, allowNull: true })
  fileSize!: number | null;

  /** REJECTED, CHANGES_REQUESTED or SUPERSEDED. */
  @Column({ type: DataType.STRING(24), allowNull: false })
  reason!: string;

  /** DELETED or FAILED. */
  @Column({ type: DataType.STRING(16), allowNull: false })
  status!: string;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 0 })
  attempts!: number;

  @Column({ type: DataType.TEXT, allowNull: true })
  lastError!: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  expiredAt!: Date | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
