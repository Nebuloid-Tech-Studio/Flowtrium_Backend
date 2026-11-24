import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/** Features an organization can be licensed for. Core Flowtrium is not listed: every organization has it. */
export enum EntitlementFeature {
  WORKZEN = 'WORKZEN',
  /**
   * Access to the Owner Tracking screen. A per-organization grant, used only when
   * WORKZEN_TRACKING_GLOBAL_ENABLED is "false" (see services/tracking-access.service.ts). It never replaces the
   * WORKZEN licence, which is always required.
   */
  WORKZEN_TRACKING = 'WORKZEN_TRACKING',
  /** Independent, default-denied permission for live screen viewing. */
  WORKZEN_LIVE_SCREENS = 'WORKZEN_LIVE_SCREENS',
}

export enum EntitlementStatus {
  ENABLED = 'ENABLED',
  DISABLED = 'DISABLED',
}

/**
 * Which paid add-ons an organization may use. This is a right to use a feature. It is separate from
 * whether the organization has connected WorkZen (workzen_connections) and from a person's role permissions.
 *
 * INACTIVE ON PURPOSE: this model is NOT listed in the `models` array of config/database.ts, so
 * sequelize.sync() does not create its table and nothing can query it. Create the table with
 * migrations/add-organization-entitlements.sql first, then register the model (a later step).
 * The foreign key to organization_settings(id) is created by the migration with ON DELETE RESTRICT. It is
 * deliberately NOT declared with @ForeignKey here: Sequelize's default for a required foreign key is
 * ON DELETE CASCADE. If this model is ever registered and its association declared, onDelete must be set to
 * 'RESTRICT' explicitly. Organization purge deletes these rows first (services/deletion.service.ts).
 */
@Table({
  tableName: 'organization_entitlements',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['organizationId', 'feature'], name: 'organization_entitlements_org_feature_unique' },
    { fields: ['feature', 'status'], name: 'organization_entitlements_feature_status_index' },
  ],
})
export class OrganizationEntitlement extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  /** A string rather than a database enum, so a new feature never needs a manual enum change on the hosted database. */
  @Column({ type: DataType.STRING(32), allowNull: false })
  feature!: string;

  @Column({ type: DataType.STRING(16), allowNull: false, defaultValue: EntitlementStatus.ENABLED })
  status!: EntitlementStatus;

  /** The Super Admin's user id, or null for the backward-compatibility grant made by the migration. */
  @Column({ type: DataType.INTEGER, allowNull: true })
  grantedBy!: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  grantedAt!: Date | null;

  /** The Super Admin's user id who revoked it. Cleared when the feature is granted again. */
  @Column({ type: DataType.INTEGER, allowNull: true })
  revokedBy!: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  revokedAt!: Date | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  notes!: string | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
