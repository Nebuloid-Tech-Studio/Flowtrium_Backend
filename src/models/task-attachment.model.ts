import {
  Table,
  Column,
  Model,
  DataType,
  CreatedAt,
  UpdatedAt,
  ForeignKey,
  BelongsTo,
} from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { Task } from './task.model';
import { User } from './user.model';

@Table({
  tableName: 'task_attachments',
  timestamps: true,
})
export class TaskAttachment extends Model {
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

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
  })
  originalName!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
  })
  fileName!: string;

  @Column({
    type: DataType.STRING(500),
    allowNull: false,
  })
  storageKey!: string;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
  })
  mimeType!: string;

  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  fileSize!: number;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  uploadedBy!: number;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @BelongsTo(() => Task)
  task!: Task;

  @BelongsTo(() => User, 'uploadedBy')
  uploader!: User;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
