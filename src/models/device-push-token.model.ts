import { Table, Column, Model, DataType, Index, CreatedAt, UpdatedAt } from 'sequelize-typescript';

@Table({ tableName: 'device_push_tokens', timestamps: true, indexes: [{ name: 'device_push_tokens_user', fields: ['userId'] }] })
export class DevicePushToken extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  @Index({ name: 'device_push_tokens_token_unique', unique: true })
  @Column({ type: DataType.STRING(255), allowNull: false, unique: true })
  token!: string;

  @Column({ type: DataType.STRING(16), allowNull: false, defaultValue: 'android' })
  platform!: string;

  @Column({ type: DataType.DATE, allowNull: false, defaultValue: DataType.NOW })
  lastSeenAt!: Date;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: true })
  enabled!: boolean;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
