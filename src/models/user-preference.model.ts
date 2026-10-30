import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/** A person's own settings. People without a row use the defaults. */
@Table({ tableName: 'user_preferences', timestamps: true })
export class UserPreference extends Model {
  @Column({ type: DataType.INTEGER, primaryKey: true })
  userId!: number;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  /** Notification types the person does not want to receive. */
  @Column({ type: DataType.JSONB, allowNull: false, defaultValue: [] })
  mutedNotificationTypes!: string[];

  /** Where the app opens after signing in. */
  @Column({ type: DataType.STRING(30), allowNull: false, defaultValue: 'dashboard' })
  startPage!: string;

  @Column({ type: DataType.STRING(10), allowNull: false, defaultValue: 'month' })
  calendarView!: string;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
