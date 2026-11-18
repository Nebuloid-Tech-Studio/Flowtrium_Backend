import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';
import { WorkMode } from './attendance-session.model';

export type EntryRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

/**
 * A request to record time that was not captured by a device (a forgotten or missed day).
 * It never opens a live session. Only an approved request becomes an attendance session.
 */
@Table({ tableName: 'attendance_entry_requests', timestamps: true })
export class AttendanceEntryRequest extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  employeeId!: number;

  @Column({ type: DataType.DATE, allowNull: false })
  startedAt!: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  endedAt!: Date;

  @Column({ type: DataType.ENUM('WFO', 'WFH', 'ON_SITE'), allowNull: false, defaultValue: 'WFO' })
  workMode!: WorkMode;

  @Column({ type: DataType.TEXT, allowNull: false })
  reason!: string;

  @Column({ type: DataType.STRING(20), allowNull: false, defaultValue: 'PENDING' })
  status!: EntryRequestStatus;

  @Column({ type: DataType.INTEGER, allowNull: true })
  decidedBy!: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  decidedAt!: Date | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  decisionNote!: string | null;

  @Column({ type: DataType.UUID, allowNull: true })
  sessionId!: string | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
