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
import { AttachmentType } from '../types';

@Table({
  tableName: 'task_attachments',
  timestamps: true,
  indexes: [{ fields: ['taskId', 'attachmentType'], name: 'task_attachments_task_type_idx' }],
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
    allowNull: true,
  })
  fileName!: string | null;

  @Column({
    type: DataType.STRING(500),
    allowNull: true,
  })
  storageKey!: string | null;

  @Column({
    type: DataType.STRING(100),
    allowNull: true,
  })
  mimeType!: string | null;

  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  fileSize!: number | null;

  @Column({
    type: DataType.STRING(2048),
    allowNull: true,
  })
  url!: string | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  uploadedBy!: number;

  @Column({
    type: DataType.ENUM(...Object.values(AttachmentType)),
    allowNull: false,
    defaultValue: AttachmentType.FILE,
  })
  attachmentType!: AttachmentType;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  driveFileId!: string | null;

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
