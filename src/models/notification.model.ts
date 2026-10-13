import {
  Table,
  Column,
  Model,
  DataType,
  ForeignKey,
  BelongsTo,
  CreatedAt,
  UpdatedAt,
} from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';

@Table({
  tableName: 'notifications',
  timestamps: true,
  indexes: [
    { name: 'notifications_user_created', fields: ['userId', 'createdAt'] },
    { name: 'notifications_user_read', fields: ['userId', 'readAt'] },
  ],
})
export class Notification extends Model {
  @Column({
    type: DataType.UUID,
    defaultValue: DataType.UUIDV4,
    primaryKey: true,
  })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  /** The person this notification is for. */
  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  /** The person whose action caused it; empty for reminders the system sends. */
  @Column({ type: DataType.INTEGER, allowNull: true })
  actorId!: number | null;

  @Column({ type: DataType.STRING(40), allowNull: false })
  type!: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  title!: string;

  @Column({ type: DataType.TEXT, allowNull: true })
  message!: string | null;

  /** Where clicking the notification should lead, when it is about a task. */
  @Column({ type: DataType.UUID, allowNull: true })
  taskId!: string | null;

  @Column({ type: DataType.UUID, allowNull: true })
  projectId!: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  readAt!: Date | null;

  @BelongsTo(() => OrganizationSetting, { onDelete: 'CASCADE' })
  organization!: OrganizationSetting;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
