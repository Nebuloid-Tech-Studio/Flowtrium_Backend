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
import { Project } from './project.model';
import { Department } from './department.model';
import { User } from './user.model';
import { TaskStatus } from './task-status.model';
import { TaskMember } from './task-member.model';
import { TaskComment } from './task-comment.model';
import { TaskAttachment } from './task-attachment.model';
import { TaskActivityLog } from './task-activity-log.model';
import { TaskDeliverable } from './task-deliverable.model';
import { TaskPriority, TaskType } from '../types';

@Table({
  tableName: 'tasks',
  timestamps: true,
})
export class Task extends Model {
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

  @ForeignKey(() => Project)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  projectId!: string;

  @ForeignKey(() => Task)
  @Column({
    type: DataType.UUID,
    allowNull: true,
  })
  parentTaskId!: string | null;

  @Column({
    type: DataType.ENUM(...Object.values(TaskType)),
    allowNull: false,
    defaultValue: TaskType.TASK,
  })
  taskType!: TaskType;

  @ForeignKey(() => Department)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  departmentId!: number | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  assigneeId!: number | null;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
  })
  title!: string;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  description!: string | null;

  @Column({
    type: DataType.ENUM(...Object.values(TaskPriority)),
    allowNull: false,
    defaultValue: TaskPriority.MEDIUM,
  })
  priority!: TaskPriority;

  @ForeignKey(() => TaskStatus)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  statusId!: string;

  @Column({
    type: DataType.INTEGER,
    allowNull: false,
    defaultValue: 0,
    validate: { min: 0, max: 100 },
  })
  progress!: number;

  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  sortOrder!: number | null;

  @Column({
    type: DataType.DATEONLY,
    allowNull: true,
  })
  deadline!: string | null;

  @Column({
    type: DataType.FLOAT,
    allowNull: true,
  })
  estimatedHours!: number | null;

  @Column({
    type: DataType.FLOAT,
    allowNull: true,
  })
  actualHours!: number | null;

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

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  assignedBy!: number | null;

  @BelongsTo(() => OrganizationSetting, 'organizationId')
  organization!: OrganizationSetting;

  @BelongsTo(() => Project, 'projectId')
  project!: Project;

  @BelongsTo(() => Department, 'departmentId')
  department!: Department | null;

  @BelongsTo(() => User, 'assigneeId')
  assignee!: User | null;

  @BelongsTo(() => TaskStatus, 'statusId')
  taskStatus!: TaskStatus;

  @BelongsTo(() => User, 'createdBy')
  creator!: User;

  @BelongsTo(() => User, 'updatedBy')
  updater!: User | null;

  @BelongsTo(() => User, 'assignedBy')
  assigner!: User | null;

  @BelongsTo(() => Task, {
    as: 'parent',
    foreignKey: 'parentTaskId',
    onDelete: 'CASCADE',
  })
  parent!: Task | null;

  @HasMany(() => Task, {
    as: 'subtasks',
    foreignKey: 'parentTaskId',
  })
  subtasks!: Task[];

  @HasMany(() => TaskMember)
  taskMembers!: TaskMember[];

  @HasMany(() => TaskComment)
  comments!: TaskComment[];

  @HasMany(() => TaskAttachment)
  attachments!: TaskAttachment[];

  @HasMany(() => TaskActivityLog)
  activityLogs!: TaskActivityLog[];

  @HasMany(() => TaskDeliverable)
  deliverables!: TaskDeliverable[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
