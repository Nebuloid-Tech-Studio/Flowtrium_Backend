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
import { Department } from './department.model';

@Table({
  tableName: 'organization_project_defaults',
  timestamps: true,
})
export class OrganizationProjectDefault extends Model {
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
    type: DataType.ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT'),
    allowNull: false,
    defaultValue: 'MEDIUM',
  })
  defaultPriority!: string;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  defaultProjectManagerId!: number | null;

  @BelongsTo(() => User, 'defaultProjectManagerId')
  defaultProjectManager!: User | null;

  @ForeignKey(() => Department)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  defaultDepartmentId!: number | null;

  @BelongsTo(() => Department, 'defaultDepartmentId')
  defaultDepartment!: Department | null;

  @Column({
    type: DataType.ENUM('PRIVATE', 'TEAM', 'ORGANIZATION'),
    allowNull: false,
    defaultValue: 'PRIVATE',
  })
  defaultVisibility!: string;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  })
  allowMemberInvite!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  })
  allowFileSharing!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  })
  autoAssignProjectManager!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  })
  inheritApprovalWorkflow!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  })
  inheritWorkingSchedule!: boolean;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  })
  inheritProjectStatuses!: boolean;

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
