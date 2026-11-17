import {
  Table,
  Column,
  Model,
  DataType,
  CreatedAt,
  UpdatedAt,
  HasOne,
  HasMany,
} from "sequelize-typescript";
import { OrganizationWorkingSchedule } from "./organization-working-schedule.model";
import { OrganizationNonWorkingDay } from "./organization-non-working-day.model";
import { OrganizationHoliday } from "./organization-holiday.model";
import { OrganizationApprovalWorkflow } from "./organization-approval-workflow.model";
import { User } from "./user.model";
import { Department } from "./department.model";
import { ProjectTemplate } from "./project-template.model";
import { ProjectStatus } from "./project-status.model";
import { OrganizationProjectDefault } from "./organization-project-default.model";
import { Project } from "./project.model";
import { TaskStatus } from "./task-status.model";
import { Task } from "./task.model";
import { ProjectMember } from "./project-member.model";
import { TaskMember } from "./task-member.model";
import { TaskComment } from "./task-comment.model";
import { TaskAttachment } from "./task-attachment.model";
import { TaskActivityLog } from "./task-activity-log.model";
import { TaskDeliverable } from "./task-deliverable.model";

@Table({
  tableName: "organization_settings",
  timestamps: true,
})
export class OrganizationSetting extends Model {
  @Column({
    type: DataType.UUID,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  id!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
  })
  companyName!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  legalCompanyName!: string | null;

  @Column({
    type: DataType.STRING(500),
    allowNull: true,
  })
  websiteUrl!: string | null;

  @Column({
    type: DataType.STRING(50),
    allowNull: true,
  })
  gstNumber!: string | null;

  @Column({
    type: DataType.STRING(50),
    allowNull: true,
  })
  vatNumber!: string | null;

  @Column({
    type: DataType.TEXT,
    allowNull: false,
  })
  businessAddress!: string;

  @Column({
    type: DataType.STRING(64),
    allowNull: false,
    defaultValue: "Asia/Kolkata",
  })
  timezone!: string;

  @Column({
    type: DataType.STRING(12),
    allowNull: false,
    defaultValue: "DD/MM/YYYY",
  })
  dateFormat!: string;

  @Column({ type: DataType.STRING(3), allowNull: false, defaultValue: "12h" })
  timeFormat!: string;

  @Column({ type: DataType.STRING(3), allowNull: false, defaultValue: "INR" })
  currency!: string;

  /** The company's logo (a public URL on this server), set by the Owner; null shows the default. */
  @Column({ type: DataType.STRING(500), allowNull: true })
  logoUrl!: string | null;

  @Column({
    type: DataType.STRING(10),
    allowNull: false,
    defaultValue: "ACTIVE",
    validate: { isIn: [["ACTIVE", "INACTIVE"]] },
  })
  status!: string;

  @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  deletionScheduledFor!: Date | null;

  @HasOne(() => OrganizationWorkingSchedule)
  workingSchedule!: OrganizationWorkingSchedule;

  @HasOne(() => OrganizationApprovalWorkflow)
  approvalWorkflow!: OrganizationApprovalWorkflow;

  @HasMany(() => OrganizationNonWorkingDay)
  nonWorkingDays!: OrganizationNonWorkingDay[];

  @HasMany(() => OrganizationHoliday)
  holidays!: OrganizationHoliday[];

  @HasMany(() => User)
  users!: User[];

  @HasMany(() => Department)
  departments!: Department[];

  @HasMany(() => ProjectTemplate)
  projectTemplates!: ProjectTemplate[];

  @HasMany(() => ProjectStatus)
  projectStatuses!: ProjectStatus[];

  @HasOne(() => OrganizationProjectDefault)
  projectDefaults!: OrganizationProjectDefault;

  @HasMany(() => Project)
  projects!: Project[];

  @HasMany(() => TaskStatus)
  taskStatuses!: TaskStatus[];

  @HasMany(() => Task)
  tasks!: Task[];

  @HasMany(() => ProjectMember)
  projectMembers!: ProjectMember[];

  @HasMany(() => TaskMember)
  taskMembers!: TaskMember[];

  @HasMany(() => TaskComment)
  taskComments!: TaskComment[];

  @HasMany(() => TaskAttachment)
  taskAttachments!: TaskAttachment[];

  @HasMany(() => TaskActivityLog)
  taskActivityLogs!: TaskActivityLog[];

  @HasMany(() => TaskDeliverable)
  taskDeliverables!: TaskDeliverable[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
