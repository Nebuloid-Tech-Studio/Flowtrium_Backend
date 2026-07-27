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
import { Department } from './department.model';
import { User } from './user.model';
import { ProjectTemplateTask } from './project-template-task.model';
import { Project } from './project.model';

@Table({
  tableName: 'project_templates',
  timestamps: true,
})
export class ProjectTemplate extends Model {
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
    type: DataType.STRING(255),
    allowNull: false,
  })
  name!: string;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  description!: string | null;

  @ForeignKey(() => Department)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  defaultDepartmentId!: number | null;

  @Column({
    type: DataType.ENUM(
      'WEB_DEVELOPMENT',
      'MOBILE_APP',
      'MARKETING',
      'UI_UX',
      'CUSTOM',
    ),
    allowNull: false,
    defaultValue: 'CUSTOM',
  })
  category!: string;

  @Column({
    type: DataType.ENUM('ON_TRACK', 'AT_RISK', 'ON_HOLD'),
    allowNull: false,
    defaultValue: 'ON_TRACK',
  })
  defaultStatus!: string;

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

  @BelongsTo(() => Department)
  defaultDepartment!: Department | null;

  @BelongsTo(() => User, 'createdBy')
  creator!: User;

  @BelongsTo(() => User, 'updatedBy')
  updater!: User | null;

  @HasMany(() => ProjectTemplateTask)
  tasks!: ProjectTemplateTask[];

  @HasMany(() => Project)
  projects!: Project[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
