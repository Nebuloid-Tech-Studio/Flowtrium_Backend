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
import { ProjectTemplate } from './project-template.model';
import { Role } from './role.model';

@Table({
  tableName: 'project_template_tasks',
  timestamps: true,
})
export class ProjectTemplateTask extends Model {
  @Column({
    type: DataType.UUID,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  id!: string;

  @ForeignKey(() => ProjectTemplate)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  templateId!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
  })
  taskName!: string;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  description!: string | null;

  @ForeignKey(() => Role)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  defaultRoleId!: number | null;

  @Column({
    type: DataType.ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT'),
    allowNull: false,
    defaultValue: 'MEDIUM',
  })
  priority!: string;

  @Column({
    type: DataType.INTEGER,
    allowNull: false,
    defaultValue: 0,
  })
  sortOrder!: number;

  @BelongsTo(() => ProjectTemplate)
  template!: ProjectTemplate;

  @BelongsTo(() => Role)
  defaultRole!: Role | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
