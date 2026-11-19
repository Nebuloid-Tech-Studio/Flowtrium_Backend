import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

export enum WorkzenWebhookOutcome {
  /** Verified, new, and the newest sequence seen so far. */
  RECORDED = 'RECORDED',
  /** Verified and new, but its sequence is older than one already recorded. Stored, never applied over newer state. */
  OUT_OF_ORDER = 'OUT_OF_ORDER',
}

/**
 * One row per WorkZen event that passed verification. `eventId` is unique, so a redelivered event is
 * recognised and ignored. The payload is not stored: it can contain employee details.
 */
@Table({
  tableName: 'workzen_webhook_events',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['eventId'], name: 'workzen_webhook_events_event_id_unique' },
    { fields: ['connectionId', 'sequence'], name: 'workzen_webhook_events_connection_sequence_index' },
  ],
})
export class WorkzenWebhookEvent extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  connectionId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  eventId!: string;

  @Column({ type: DataType.STRING(64), allowNull: false })
  eventType!: string;

  @Column({ type: DataType.BIGINT, allowNull: false })
  sequence!: string;

  @Column({ type: DataType.DATE, allowNull: false })
  occurredAt!: Date;

  @Column({ type: DataType.STRING(24), allowNull: false })
  outcome!: WorkzenWebhookOutcome;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
