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
import { Role } from './role.model';
import { Department } from './department.model';
import { ProjectTemplate } from './project-template.model';
import { ProjectStatus } from './project-status.model';
import { OrganizationApprovalWorkflow } from './organization-approval-workflow.model';
import { OrganizationProjectDefault } from './organization-project-default.model';
import { Project } from './project.model';
import { TaskStatus } from './task-status.model';
import { Task } from './task.model';
import { ProjectMember } from './project-member.model';
import { TaskMember } from './task-member.model';
import { TaskComment } from './task-comment.model';
import { TaskAttachment } from './task-attachment.model';
import { TaskActivityLog } from './task-activity-log.model';
import { DeliverableVersionAnnotation } from './task-deliverable-annotation.model';

@Table({
  tableName: 'users',
  timestamps: true,
})
export class User extends Model {
  @Column({
    type: DataType.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  })
  id!: number;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
  })
  firstName!: string;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
  })
  lastName!: string;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
  })
  name!: string;

  @Column({
    type: DataType.STRING(20),
    allowNull: false,
    unique: true,
  })
  phoneNumber!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
    unique: true,
  })
  email!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  password!: string | null;
  @Column({
  type: DataType.STRING(500),
  allowNull: true,
  })
  passwordResetToken!: string | null;

  @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  tokenExpiresAt!: Date | null;

  @Column({
    type: DataType.STRING(500),
    allowNull: true,
  })
  refreshToken!: string | null;

  @ForeignKey(() => OrganizationSetting)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  organizationId!: string;

  @ForeignKey(() => Role)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  roleId!: number;

  @ForeignKey(() => Department)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  departmentId!: number | null;

  @Column({
    type: DataType.STRING(50),
    allowNull: true,
  })
  employeeCode!: string | null;

  @Column({
    type: DataType.STRING(100),
    allowNull: true,
  })
  designation!: string | null;

  @Column({
    type: DataType.STRING(500),
    allowNull: true,
  })
  avatar!: string | null;

  @Column({
    type: DataType.JSONB,
    allowNull: true,
  })
  skills!: string[] | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  createdBy!: number | null;

  @BelongsTo(() => User, 'createdBy')
  creator!: User | null;

  @Column({
    type: DataType.ENUM('ACTIVE', 'INACTIVE'),
    allowNull: false,
    defaultValue: 'ACTIVE',
  })
  status!: string;
    @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  deletionScheduledFor!: Date | null;

  @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  lastLogin!: Date | null;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @BelongsTo(() => Role)
  role!: Role;

  @BelongsTo(() => Department)
  department!: Department;

  @HasMany(() => ProjectTemplate, 'createdBy')
  createdTemplates!: ProjectTemplate[];

  @HasMany(() => ProjectTemplate, 'updatedBy')
  updatedTemplates!: ProjectTemplate[];

  @HasMany(() => ProjectStatus, 'createdBy')
  createdStatuses!: ProjectStatus[];

  @HasMany(() => TaskStatus, 'createdBy')
  createdTaskStatuses!: TaskStatus[];

  @HasMany(() => TaskStatus, 'updatedBy')
  updatedTaskStatuses!: TaskStatus[];

  @HasMany(() => ProjectStatus, 'updatedBy')
  updatedStatuses!: ProjectStatus[];

  @HasMany(() => OrganizationApprovalWorkflow, 'createdBy')
  createdApprovalWorkflows!: OrganizationApprovalWorkflow[];

  @HasMany(() => OrganizationApprovalWorkflow, 'updatedBy')
  updatedApprovalWorkflows!: OrganizationApprovalWorkflow[];

  @HasMany(() => OrganizationProjectDefault, 'createdBy')
  createdProjectDefaults!: OrganizationProjectDefault[];

  @HasMany(() => OrganizationProjectDefault, 'updatedBy')
  updatedProjectDefaults!: OrganizationProjectDefault[];

  @HasMany(() => Project, 'ownerId')
  ownedProjects!: Project[];

  @HasMany(() => Project, 'managerId')
  managedProjects!: Project[];

  @HasMany(() => Project, 'createdBy')
  createdProjects!: Project[];

  @HasMany(() => Project, 'updatedBy')
  updatedProjects!: Project[];

  @HasMany(() => Project, 'archivedBy')
  archivedProjects!: Project[];

  @HasMany(() => Task, 'assigneeId')
  assignedTasks!: Task[];

  @HasMany(() => Task, 'createdBy')
  createdTasks!: Task[];

  @HasMany(() => Task, 'updatedBy')
  updatedTasks!: Task[];

  @HasMany(() => ProjectMember)
  projectMemberships!: ProjectMember[];

  @HasMany(() => TaskMember)
  taskMemberships!: TaskMember[];

  @HasMany(() => TaskComment)
  taskComments!: TaskComment[];

  @HasMany(() => TaskAttachment, 'uploadedBy')
  uploadedAttachments!: TaskAttachment[];

  @HasMany(() => TaskActivityLog)
  taskActivityLogs!: TaskActivityLog[];

  @HasMany(() => DeliverableVersionAnnotation)
  deliverableAnnotations!: DeliverableVersionAnnotation[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
