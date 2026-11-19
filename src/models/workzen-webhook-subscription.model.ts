import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/**
 * The WorkZen webhook subscription for one connection. Signing secrets are encrypted with
 * WORKZEN_ENCRYPTION_KEY. `previousEncryptedSecret` is kept only for the rotation grace period.
 * `lastSequence` is the highest event sequence applied, used to detect stale or out-of-order events.
 */
@Table({
  tableName: 'workzen_webhook_subscriptions',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['connectionId'], name: 'workzen_webhook_subscriptions_connection_unique' },
    { unique: true, fields: ['workzenSubscriptionId'], name: 'workzen_webhook_subscriptions_remote_unique' },
  ],
})
export class WorkzenWebhookSubscription extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  connectionId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  workzenSubscriptionId!: string;

  @Column({ type: DataType.TEXT, allowNull: false })
  encryptedSecret!: string;

  @Column({ type: DataType.TEXT, allowNull: true })
  previousEncryptedSecret!: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  previousSecretExpiresAt!: Date | null;

  @Column({ type: DataType.BIGINT, allowNull: false, defaultValue: 0 })
  lastSequence!: string;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
