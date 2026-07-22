import {
  Table,
  Column,
  Model,
  DataType,
  CreatedAt,
  UpdatedAt,
  HasMany,
  ForeignKey,
  BelongsTo,
} from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { RolePermission } from './role-permission.model';
import { User } from './user.model';
import { ProjectTemplateTask } from './project-template-task.model';

@Table({
  tableName: 'roles',
  timestamps: true,
})
export class Role extends Model {
  @Column({
    type: DataType.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  })
  id!: number;

  @ForeignKey(() => OrganizationSetting)
  @Column({
    type: DataType.UUID,
    allowNull: true,
  })
  organizationId!: string | null;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
  })
  name!: string;

  @Column({
    type: DataType.STRING(500),
    allowNull: true,
  })
  description!: string | null;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  })
  isSystem!: boolean;

  @BelongsTo(() => OrganizationSetting, 'organizationId')
  organization!: OrganizationSetting;

  @HasMany(() => RolePermission)
  rolePermissions!: RolePermission[];

  @HasMany(() => User)
  users!: User[];

  @HasMany(() => ProjectTemplateTask)
  templateTasks!: ProjectTemplateTask[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
