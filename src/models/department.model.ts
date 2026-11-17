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
import { User } from './user.model';
import { ProjectTemplate } from './project-template.model';
import { Project } from './project.model';
import { Task } from './task.model';

@Table({
  tableName: 'departments',
  timestamps: true,
})
export class Department extends Model {
  @Column({
    type: DataType.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  })
  id!: number;

  @ForeignKey(() => OrganizationSetting)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  organizationId!: string;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
  })
  name!: string;

  @Column({
    type: DataType.STRING(50),
    allowNull: false,
  })
  code!: string;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  description!: string | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  headOfDepartmentId!: number | null;

  @BelongsTo(() => User, 'headOfDepartmentId')
  headOfDepartment!: User | null;

  @ForeignKey(() => Department)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  parentDepartmentId!: number | null;

  @BelongsTo(() => Department, 'parentDepartmentId')
  parentDepartment!: Department | null;

  @HasMany(() => Department, 'parentDepartmentId')
  childDepartments!: Department[];

  @Column({
    type: DataType.ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED'),
    allowNull: false,
    defaultValue: 'ACTIVE',
  })
  status!: string;

  /** Job titles used in this department (e.g. "Senior Designer"); people can also have a custom one. */
  @Column({ type: DataType.JSONB, allowNull: false, defaultValue: [] })
  designations!: string[];

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  createdBy!: number | null;

  @BelongsTo(() => User, 'createdBy')
  creator!: User | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  updatedBy!: number | null;

  @BelongsTo(() => User, 'updatedBy')
  updater!: User | null;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @HasMany(() => User)
  users!: User[];

  @HasMany(() => ProjectTemplate)
  projectTemplates!: ProjectTemplate[];

  @HasMany(() => Project)
  projects!: Project[];

  @HasMany(() => Task)
  tasks!: Task[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
