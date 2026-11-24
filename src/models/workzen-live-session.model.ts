import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

export enum WorkzenLiveSessionStatus {
  ACTIVE = 'ACTIVE',
  /** A stop was requested or required. The matching stop at WorkZen is still being delivered. */
  STOPPING = 'STOPPING',
  ENDED = 'ENDED',
}

/**
 * Flowtrium's record of a live-screen session it started at WorkZen. It exists so that a session id sent by the
 * browser can be checked against the Owner and organization that created it, and so a stop that WorkZen could not
 * be told about is retried until it is delivered.
 *
 * No foreign keys, like the other WorkZen tables; cleaned up in services/deletion.service.ts.
 */
@Table({
  tableName: 'workzen_live_sessions',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['connectionId', 'workzenSessionId'], name: 'workzen_live_sessions_remote_unique' },
    { fields: ['organizationId', 'status'], name: 'workzen_live_sessions_org_status_index' },
    { fields: ['viewerLinkId', 'status'], name: 'workzen_live_sessions_link_status_index' },
    { fields: ['status', 'nextStopAt'], name: 'workzen_live_sessions_stop_due_index' },
  ],
})
export class WorkzenLiveSession extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  connectionId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  viewerLinkId!: string;

  /** The Flowtrium Owner who started the session. */
  @Column({ type: DataType.INTEGER, allowNull: false })
  ownerUserId!: number;

  /** The employee being viewed (a Flowtrium user in the same organization). */
  @Column({ type: DataType.INTEGER, allowNull: false })
  employeeUserId!: number;

  @Column({ type: DataType.STRING(64), allowNull: false })
  workzenSessionId!: string;

  @Column({ type: DataType.STRING(16), allowNull: false, defaultValue: WorkzenLiveSessionStatus.ACTIVE })
  status!: WorkzenLiveSessionStatus;

  @Column({ type: DataType.DATE, allowNull: false })
  startedAt!: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  expiresAt!: Date;

  @Column({ type: DataType.DATE, allowNull: true })
  endedAt!: Date | null;

  /** A fixed reason code (for example VIEWER_STOPPED or OWNER_ROLE_LOST). */
  @Column({ type: DataType.STRING(64), allowNull: true })
  endReason!: string | null;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 0 })
  stopAttempts!: number;

  @Column({ type: DataType.DATE, allowNull: true })
  nextStopAt!: Date | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
