import { Table, Column, Model, DataType, ForeignKey, BelongsTo } from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { User } from './user.model';

export type DeviceType = 'DESKTOP' | 'MOBILE' | 'KIOSK';

/** Trusted attendance devices. Revocation keeps the row for historical session attribution. */
@Table({ tableName: 'device_agents', timestamps: true, indexes: [
  { fields: ['organizationId', 'isActive'] },
] })
export class DeviceAgent extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, allowNull: false, onDelete: 'CASCADE' })
  organizationId!: string;

  @Column({ type: DataType.STRING(100), allowNull: false })
  name!: string;

  @Column({ type: DataType.STRING(64), allowNull: false, unique: true })
  agentKey!: string;

  @Column({ type: DataType.STRING(128), allowNull: false })
  agentSecretHash!: string;

  @Column({ type: DataType.ENUM('DESKTOP', 'MOBILE', 'KIOSK'), allowNull: false })
  deviceType!: DeviceType;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: true })
  isActive!: boolean;

  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, allowNull: true, onDelete: 'SET NULL' })
  registeredBy!: number | null;

  @Column(DataType.DATE)
  lastSeenAt!: Date | null;

  @Column(DataType.STRING(45))
  lastIp!: string | null;

  @Column(DataType.DATE)
  revokedAt!: Date | null;

  @BelongsTo(() => OrganizationSetting, { onDelete: 'CASCADE' })
  organization!: OrganizationSetting;

  @BelongsTo(() => User, { foreignKey: 'registeredBy', onDelete: 'SET NULL' })
  registrar!: User | null;
}
