import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

export enum WorkzenConnectionStatus {
  CONNECTED = 'CONNECTED',
  DISCONNECTED = 'DISCONNECTED',
  REAUTH_REQUIRED = 'REAUTH_REQUIRED',
  /** Disconnect was requested but WorkZen could not confirm revocation. Credentials are kept so it can be retried. */
  REVOCATION_PENDING = 'REVOCATION_PENDING',
}

/**
 * One WorkZen link per Flowtrium organization. Credentials are encrypted in `encryptedCredentials`
 * and are never returned by the API. Deliberately a separate table: organization_integrations has
 * a Postgres enum shared with Google, and changing an enum needs manual SQL on the hosted database.
 */
@Table({
  tableName: 'workzen_connections',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['organizationId'], name: 'workzen_connections_organization_id_unique' },
    { fields: ['status'], name: 'workzen_connections_status_index' },
  ],
})
export class WorkzenConnection extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.STRING(32), allowNull: false, defaultValue: WorkzenConnectionStatus.CONNECTED })
  status!: WorkzenConnectionStatus;

  @Column({ type: DataType.STRING(255), allowNull: true })
  workzenOrganizationId!: string | null;

  @Column({ type: DataType.STRING(255), allowNull: true })
  workzenOrganizationName!: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  scopes!: string | null;

  /** AES-GCM payload holding the access and refresh tokens. Null once disconnected. */
  @Column({ type: DataType.TEXT, allowNull: true })
  encryptedCredentials!: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  accessTokenExpiresAt!: Date | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  connectedByUserId!: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  connectedAt!: Date | null;

  @Column({ type: DataType.DATE, allowNull: true })
  lastSuccessfulSyncAt!: Date | null;

  @Column({ type: DataType.DATE, allowNull: true })
  lastAttemptedSyncAt!: Date | null;

  @Column({ type: DataType.STRING(32), allowNull: true })
  syncStatus!: string | null;

  /** A fixed reason code only (e.g. TOKEN_EXPIRED). Never a raw provider message. */
  @Column({ type: DataType.STRING(64), allowNull: true })
  lastErrorCode!: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  disconnectedAt!: Date | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
