import {
  Table,
  Column,
  Model,
  DataType,
  CreatedAt,
  UpdatedAt,
  DeletedAt,
  ForeignKey,
  BelongsTo,
  HasMany,
} from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { User } from './user.model';
import { Department } from './department.model';
import { ProjectStatus } from './project-status.model';
import { ProjectTemplate } from './project-template.model';
import { Task } from './task.model';
import { ProjectMember } from './project-member.model';
import { ProjectPriority, ProjectVisibility, ProjectApprovalState, ProjectStatus as ProjectStatusEnum } from '../types';

@Table({
  tableName: 'projects',
  timestamps: true,
  paranoid: true,
})
export class Project extends Model {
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

  @Column({
    type: DataType.STRING(50),
    allowNull: false,
  })
  projectCode!: string;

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
    type: DataType.STRING(100),
    allowNull: true,
  })
  projectType!: string | null;

  @ForeignKey(() => ProjectStatus)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  statusId!: string;

  @Column({
    type: DataType.ENUM(...Object.values(ProjectPriority)),
    allowNull: false,
    defaultValue: ProjectPriority.MEDIUM,
  })
  priority!: ProjectPriority;

  @Column({
    type: DataType.ENUM(...Object.values(ProjectVisibility)),
    allowNull: false,
    defaultValue: ProjectVisibility.PRIVATE,
  })
  visibility!: ProjectVisibility;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  ownerId!: number;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  managerId!: number;

  @ForeignKey(() => Department)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  departmentId!: number | null;

  @ForeignKey(() => ProjectTemplate)
  @Column({
    type: DataType.UUID,
    allowNull: true,
  })
  templateId!: string | null;

  @Column({
    type: DataType.ENUM(...Object.values(ProjectStatusEnum)),
    allowNull: true,
    defaultValue: ProjectStatusEnum.ACTIVE,
  })
  status!: ProjectStatusEnum;

  @Column({
    type: DataType.DATEONLY,
    allowNull: true,
  })
  startDate!: string | null;

  @Column({
    type: DataType.DATEONLY,
    allowNull: true,
  })
  endDate!: string | null;

  @Column({
    type: DataType.DATEONLY,
    allowNull: true,
  })
  deadline!: string | null;

  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  estimatedDuration!: number | null;

  @Column({
    type: DataType.DATEONLY,
    allowNull: true,
  })
  actualCompletionDate!: string | null;

  @Column({
    type: DataType.INTEGER,
    allowNull: false,
    defaultValue: 0,
    validate: { min: 0, max: 100 },
  })
  progress!: number;

  @Column({
    type: DataType.ENUM(...Object.values(ProjectApprovalState)),
    allowNull: false,
    defaultValue: ProjectApprovalState.NOT_REQUIRED,
  })
  approvalState!: ProjectApprovalState;

  @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  archivedAt!: Date | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  archivedBy!: number | null;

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

  @DeletedAt
  deletedAt!: Date | null;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  driveFolderId!: string | null;

  @BelongsTo(() => OrganizationSetting, 'organizationId')
  organization!: OrganizationSetting;

  @BelongsTo(() => ProjectStatus, 'statusId')
  projectStatus!: ProjectStatus;

  @BelongsTo(() => User, 'ownerId')
  owner!: User;

  @BelongsTo(() => User, 'managerId')
  manager!: User;

  @BelongsTo(() => Department, 'departmentId')
  department!: Department | null;

  @BelongsTo(() => ProjectTemplate, 'templateId')
  template!: ProjectTemplate | null;

  @BelongsTo(() => User, 'createdBy')
  creator!: User;

  @BelongsTo(() => User, 'updatedBy')
  updater!: User | null;

  @BelongsTo(() => User, 'archivedBy')
  archiver!: User | null;

  @HasMany(() => Task)
  tasks!: Task[];

  @HasMany(() => ProjectMember)
  projectMembers!: ProjectMember[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
