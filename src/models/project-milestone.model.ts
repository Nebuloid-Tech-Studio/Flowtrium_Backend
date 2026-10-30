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
} from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { Project } from './project.model';

// A milestone is a dated checkpoint in a project (for example "Design approved" or "Launch").
@Table({
  tableName: 'project_milestones',
  timestamps: true,
  paranoid: true,
})
export class ProjectMilestone extends Model {
  @Column({
    type: DataType.UUID,
    defaultValue: DataType.UUIDV4,
    primaryKey: true,
  })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @ForeignKey(() => Project)
  @Column({ type: DataType.UUID, allowNull: false })
  projectId!: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  title!: string;

  @Column({ type: DataType.TEXT, allowNull: true })
  description!: string | null;

  @Column({ type: DataType.DATEONLY, allowNull: false })
  dueDate!: string;

  @Column({ type: DataType.DATE, allowNull: true })
  completedAt!: Date | null;

  @Column({ type: DataType.INTEGER, allowNull: false })
  createdBy!: number;

  @Column({ type: DataType.INTEGER, allowNull: true })
  updatedBy!: number | null;

  @BelongsTo(() => Project, { onDelete: 'CASCADE' })
  project!: Project;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;

  @DeletedAt
  deletedAt!: Date | null;
}
