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
import { User } from './user.model';

@Table({
  tableName: 'organization_approval_workflows',
  timestamps: true,
})
export class OrganizationApprovalWorkflow extends Model {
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
    unique: true,
  })
  organizationId!: string;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  })
  approvalRequiredBeforeCompletion!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  })
  multiLevelApproval!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  })
  managerApprovalRequired!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  })
  ownerApprovalRequired!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  })
  autoNotifyManager!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  })
  autoNotifyAdmin!: boolean;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  createdBy!: number | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  updatedBy!: number | null;

  @BelongsTo(() => User, 'createdBy')
  creator!: User | null;

  @BelongsTo(() => User, 'updatedBy')
  updater!: User | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
