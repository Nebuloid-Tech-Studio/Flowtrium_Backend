import {
  Table,
  Column,
  Model,
  DataType,
  CreatedAt,
  ForeignKey,
  BelongsTo,
} from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { Task } from './task.model';
import { User } from './user.model';
import { TaskActivityAction } from '../types';

@Table({
  tableName: 'task_activity_logs',
  timestamps: true,
})
export class TaskActivityLog extends Model {
  @Column({
    type: DataType.UUID,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  organizationId!: string;

  @ForeignKey(() => Task)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  taskId!: string;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  userId!: number;

  @Column({
    type: DataType.ENUM(...Object.values(TaskActivityAction)),
    allowNull: false,
  })
  action!: TaskActivityAction;

  @Column({
    type: DataType.JSONB,
    allowNull: true,
  })
  details!: object | null;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @BelongsTo(() => Task)
  task!: Task;

  @BelongsTo(() => User)
  user!: User;

  @CreatedAt
  createdAt!: Date;
}
