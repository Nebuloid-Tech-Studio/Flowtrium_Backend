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
import { User } from './user.model';
import { ProjectStatus, ProjectPriority } from '../types';

@Table({
  tableName: 'projects',
  timestamps: true,
})
export class Project extends Model {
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
  name!: string;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  description!: string | null;

  @Column({
    type: DataType.ENUM(...Object.values(ProjectStatus)),
    allowNull: false,
    defaultValue: ProjectStatus.ACTIVE,
  })
  status!: ProjectStatus;

  @Column({
    type: DataType.ENUM(...Object.values(ProjectPriority)),
    allowNull: false,
    defaultValue: ProjectPriority.MEDIUM,
  })
  priority!: ProjectPriority;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  managerId!: number;

  @Column({
    type: DataType.DATEONLY,
    allowNull: true,
  })
  startDate!: string | null;

  @Column({
    type: DataType.DATEONLY,
    allowNull: true,
  })
  deadline!: string | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  createdBy!: number;

  @BelongsTo(() => User, 'managerId')
  manager!: User;

  @BelongsTo(() => User, 'createdBy')
  creator!: User;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
