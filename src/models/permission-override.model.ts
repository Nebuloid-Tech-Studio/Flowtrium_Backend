import { Table, Column, Model, DataType, ForeignKey } from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { Role } from './role.model';
import { User } from './user.model';
import { Permission } from './permission.model';
import { AccessLevel } from '../types';

@Table({ tableName: 'organization_role_permissions', timestamps: true })
export class OrganizationRolePermission extends Model {
  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, primaryKey: true, onDelete: 'CASCADE' })
  organizationId!: string;

  @ForeignKey(() => Role)
  @Column({ type: DataType.INTEGER, primaryKey: true, onDelete: 'CASCADE' })
  roleId!: number;

  @ForeignKey(() => Permission)
  @Column({ type: DataType.INTEGER, primaryKey: true, onDelete: 'CASCADE' })
  permissionId!: number;

  @Column({ type: DataType.STRING(20), allowNull: false })
  accessLevel!: AccessLevel;
}

@Table({ tableName: 'user_permission_overrides', timestamps: true })
export class UserPermissionOverride extends Model {
  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, primaryKey: true, onDelete: 'CASCADE' })
  organizationId!: string;

  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, primaryKey: true, onDelete: 'CASCADE' })
  userId!: number;

  @ForeignKey(() => Permission)
  @Column({ type: DataType.INTEGER, primaryKey: true, onDelete: 'CASCADE' })
  permissionId!: number;

  @Column({ type: DataType.STRING(20), allowNull: false })
  accessLevel!: AccessLevel;
}
