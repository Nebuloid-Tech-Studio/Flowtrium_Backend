import { Op } from 'sequelize';
import { Table, Column, Model, DataType, ForeignKey, BelongsTo, HasMany } from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { User } from './user.model';
import { DeviceAgent } from './device-agent.model';
import { AttendanceBreak } from './attendance-break.model';

export type WorkMode = 'WFO' | 'WFH' | 'ON_SITE';

@Table({ tableName: 'attendance_sessions', timestamps: true, indexes: [
  { name: 'attendance_check_in_request_unique', unique: true, fields: ['organizationId', 'employeeId', 'checkInRequestId'] },
  { unique: true, fields: ['organizationId', 'employeeId'], where: { endedAt: { [Op.is]: null } }, name: 'attendance_one_open_session' },
  { fields: ['organizationId', 'startedAt'] },
] })
export class AttendanceSession extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, allowNull: false })
  employeeId!: number;

  /** Null for approved manual entries, which have no device. */
  @ForeignKey(() => DeviceAgent)
  @Column({ type: DataType.UUID, allowNull: true })
  agentId!: string | null;

  /** DEVICE for sessions from a registered device; MANUAL for approved manual entries. */
  @Column({ type: DataType.STRING(10), allowNull: false, defaultValue: 'DEVICE' })
  source!: 'DEVICE' | 'MANUAL';

  @Column({ type: DataType.UUID, allowNull: true })
  manualEntryId!: string | null;

  @Column({ type: DataType.ENUM('WFO', 'WFH', 'ON_SITE'), allowNull: false, defaultValue: 'WFO' })
  workMode!: WorkMode;

  @Column({ type: DataType.DATE, allowNull: false })
  startedAt!: Date;

  @Column(DataType.DATE)
  endedAt!: Date | null;

  @Column({ type: DataType.UUID, allowNull: false })
  checkInRequestId!: string;

  @Column(DataType.STRING(45))
  ipAddress!: string | null;

  @Column(DataType.TEXT)
  notes!: string | null;

  @BelongsTo(() => OrganizationSetting, { onDelete: 'CASCADE' })
  organization!: OrganizationSetting;

  @BelongsTo(() => User, { onDelete: 'CASCADE' })
  employee!: User;

  @BelongsTo(() => DeviceAgent, { onDelete: 'RESTRICT' })
  agent!: DeviceAgent;

  @HasMany(() => AttendanceBreak)
  breaks!: AttendanceBreak[];
}
