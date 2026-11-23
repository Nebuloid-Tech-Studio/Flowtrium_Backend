import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

export enum UpgradeRequestStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

/**
 * An Owner's request for a paid feature. Separate from the signup AccessRequest table, which creates
 * organizations and must not be reused for this. UNTESTED and INACTIVE: not listed in the `models` array of
 * config/database.ts. Activation order: see GUIDE licensing-step7.md.
 *
 * Rows are history: nothing deletes a request except organization purge. `requestedBy` and `reviewedBy` are
 * plain user ids with no foreign key, matching the WorkZen tables, so deleting a user keeps the history.
 * Like the entitlement table, the organization foreign key is ON DELETE RESTRICT (created by the migration,
 * not declared here, because Sequelize defaults to CASCADE).
 */
@Table({
  tableName: 'organization_upgrade_requests',
  timestamps: true,
  indexes: [
    // At most one PENDING request per organization and feature. Partial, so history rows are unaffected.
    {
      unique: true,
      fields: ['organizationId', 'feature'],
      where: { status: UpgradeRequestStatus.PENDING },
      name: 'organization_upgrade_requests_one_pending',
    },
    { fields: ['organizationId', 'createdAt'], name: 'organization_upgrade_requests_org_created_index' },
    { fields: ['status'], name: 'organization_upgrade_requests_status_index' },
  ],
})
export class OrganizationUpgradeRequest extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  requestedBy!: number;

  /** A string, so a new feature needs no enum change on the hosted database. Today only WORKZEN is valid. */
  @Column({ type: DataType.STRING(32), allowNull: false })
  feature!: string;

  @Column({ type: DataType.STRING(16), allowNull: false, defaultValue: UpgradeRequestStatus.PENDING })
  status!: UpgradeRequestStatus;

  @Column({ type: DataType.TEXT, allowNull: true })
  requestMessage!: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  reviewedBy!: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  reviewedAt!: Date | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  reviewNote!: string | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
