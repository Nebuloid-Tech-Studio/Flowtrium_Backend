import { Op } from 'sequelize';
import { Table, Column, Model, DataType, ForeignKey, BelongsTo } from 'sequelize-typescript';
import { AttendanceSession } from './attendance-session.model';

@Table({ tableName: 'attendance_breaks', timestamps: true, indexes: [
  { fields: ['sessionId'] },
  { unique: true, fields: ['sessionId'], where: { endedAt: { [Op.is]: null } }, name: 'attendance_one_open_break' },
] })
export class AttendanceBreak extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  id!: string;

  @ForeignKey(() => AttendanceSession)
  @Column({ type: DataType.UUID, allowNull: false })
  sessionId!: string;

  @Column({ type: DataType.DATE, allowNull: false })
  startedAt!: Date;

  @Column(DataType.DATE)
  endedAt!: Date | null;

  @Column(DataType.STRING(200))
  reason!: string | null;

  @BelongsTo(() => AttendanceSession, { onDelete: 'CASCADE' })
  session!: AttendanceSession;
}
