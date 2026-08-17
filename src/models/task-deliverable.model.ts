import {
  Table,
  Column,
  Model,
  DataType,
  CreatedAt,
  UpdatedAt,
  ForeignKey,
  BelongsTo,
  HasMany,
} from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { Task } from './task.model';
import { User } from './user.model';
import { TaskDeliverableVersion } from './task-deliverable-version.model';
import { DeliverableApprovalState } from '../types';

@Table({
  tableName: 'task_deliverables',
  timestamps: true,
  indexes: [
    { fields: ['organizationId'], name: 'task_deliverables_organization_id_index' },
    { fields: ['taskId'], name: 'task_deliverables_task_id_index' },
    { fields: ['approvalStatus'], name: 'task_deliverables_approval_status_index' },
  ],
})
export class TaskDeliverable extends Model {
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
  name!: string;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  description!: string | null;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  })
  requiresApproval!: boolean;

  @Column({
    type: DataType.ENUM(...Object.values(DeliverableApprovalState)),
    allowNull: true,
  })
  approvalStatus!: DeliverableApprovalState | null;

  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  latestVersionNumber!: number | null;

  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  sortOrder!: number | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  createdBy!: number;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  updatedBy!: number | null;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @BelongsTo(() => Task)
  task!: Task;

  @BelongsTo(() => User, 'createdBy')
  creator!: User;

  @BelongsTo(() => User, 'updatedBy')
  updater!: User | null;

  @HasMany(() => TaskDeliverableVersion)
  versions!: TaskDeliverableVersion[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
