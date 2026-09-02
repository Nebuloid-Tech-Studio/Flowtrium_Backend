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
import { TaskDeliverable } from './task-deliverable.model';
import { User } from './user.model';
import { AttachmentType, DeliverableApprovalState } from '../types';

@Table({
  tableName: 'task_deliverable_versions',
  timestamps: true,
  indexes: [
    { fields: ['organizationId'], name: 'task_deliverable_versions_organization_id_index' },
    { fields: ['deliverableId'], name: 'task_deliverable_versions_deliverable_id_index' },
    { fields: ['approvalStatus'], name: 'task_deliverable_versions_approval_status_index' },
  ],
})
export class TaskDeliverableVersion extends Model {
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

  @ForeignKey(() => TaskDeliverable)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  deliverableId!: string;

  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  versionNumber!: number;

  @Column({
    type: DataType.ENUM(...Object.values(AttachmentType)),
    allowNull: false,
    defaultValue: AttachmentType.FILE,
  })
  deliveryType!: AttachmentType;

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

  @Column({
    type: DataType.ENUM(...Object.values(DeliverableApprovalState)),
    allowNull: true,
  })
  approvalStatus!: DeliverableApprovalState | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  submittedBy!: number | null;

  @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  submittedAt!: Date | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  decidedBy!: number | null;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  decisionComment!: string | null;

  @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  decidedAt!: Date | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  uploadedBy!: number;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  driveFileId!: string | null;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @BelongsTo(() => TaskDeliverable)
  deliverable!: TaskDeliverable;

  @BelongsTo(() => User, 'submittedBy')
  submitter!: User | null;

  @BelongsTo(() => User, 'decidedBy')
  decider!: User | null;

  @BelongsTo(() => User, 'uploadedBy')
  uploader!: User;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
