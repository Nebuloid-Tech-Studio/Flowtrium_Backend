import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

export enum WorkzenViewerLinkStatus {
  /** A request exists at WorkZen and waits for the WorkZen owner to approve it. */
  PENDING = 'PENDING',
  ACTIVE = 'ACTIVE',
  /** Withdrawn locally. The matching revocation at WorkZen is still being delivered. */
  REVOKING = 'REVOKING',
  REVOKED = 'REVOKED',
  EXPIRED = 'EXPIRED',
}

/**
 * Binds one Flowtrium Owner to a verified WorkZen owner for live screens. One link per Owner per connection.
 * The WorkZen side proved who the person is; this row records that Flowtrium asked, for whom, and what is left to
 * revoke. The PKCE verifier is encrypted at rest and cleared as soon as the link is completed or expires.
 *
 * Deliberately no foreign keys, like the other WorkZen tables. Organization purge and user deletion clean it up in
 * services/deletion.service.ts.
 */
@Table({
  tableName: 'workzen_viewer_links',
  timestamps: true,
  indexes: [
    // One open link per Owner and connection. REVOKING counts as open, so a new link waits for the revocation.
    {
      unique: true,
      fields: ['connectionId', 'userId'],
      name: 'workzen_viewer_links_open_unique',
      where: { status: ['PENDING', 'ACTIVE', 'REVOKING'] },
    },
    { fields: ['organizationId', 'status'], name: 'workzen_viewer_links_org_status_index' },
    { fields: ['status', 'nextRevokeAt'], name: 'workzen_viewer_links_revoke_due_index' },
  ],
})
export class WorkzenViewerLink extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  connectionId!: string;

  /** The Flowtrium Owner. Sent to WorkZen as externalUserId. Taken from the authenticated session only. */
  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  @Column({ type: DataType.STRING(16), allowNull: false, defaultValue: WorkzenViewerLinkStatus.PENDING })
  status!: WorkzenViewerLinkStatus;

  @Column({ type: DataType.STRING(64), allowNull: true })
  workzenRequestId!: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  encryptedVerifier!: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  requestExpiresAt!: Date | null;

  @Column({ type: DataType.DATE, allowNull: true })
  linkedAt!: Date | null;

  /** Last time WorkZen confirmed this link is still active. */
  @Column({ type: DataType.DATE, allowNull: true })
  lastVerifiedAt!: Date | null;

  @Column({ type: DataType.DATE, allowNull: true })
  revokedAt!: Date | null;

  /** A fixed reason code (for example OWNER_ROLE_LOST). Never provider text. */
  @Column({ type: DataType.STRING(64), allowNull: true })
  revokeReason!: string | null;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 0 })
  revokeAttempts!: number;

  @Column({ type: DataType.DATE, allowNull: true })
  nextRevokeAt!: Date | null;

  @Column({ type: DataType.STRING(64), allowNull: true })
  lastErrorCode!: string | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
