import { Table, Column, Model, DataType, CreatedAt, UpdatedAt, ForeignKey, BelongsTo } from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { Project } from './project.model';
import { User } from './user.model';

/** A folder people create inside a project's own files (Files & Assets). One level deep. */
@Table({
  tableName: 'project_file_folders',
  timestamps: true,
  indexes: [{ fields: ['projectId'], name: 'project_file_folders_project_idx' }],
})
export class ProjectFileFolder extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @ForeignKey(() => Project)
  @Column({ type: DataType.UUID, allowNull: false })
  projectId!: string;

  @Column({ type: DataType.STRING(100), allowNull: false })
  name!: string;

  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, allowNull: false })
  createdBy!: number;

  @BelongsTo(() => Project)
  project!: Project;

  @BelongsTo(() => User, 'createdBy')
  creator!: User;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
