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
import { OrganizationSetting } from './organization.model';
import { Role } from './role.model';
import { Department } from './department.model';

@Table({
  tableName: 'users',
  timestamps: true,
})
export class User extends Model {
  @Column({
    type: DataType.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  })
  id!: number;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
  })
  name!: string;

  @Column({
    type: DataType.STRING(20),
    allowNull: false,
    unique: true,
  })
  phoneNumber!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
    unique: true,
  })
  email!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
  })
  password!: string;

  @Column({
    type: DataType.STRING(500),
    allowNull: true,
  })
  refreshToken!: string | null;

  @ForeignKey(() => OrganizationSetting)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  organizationId!: string;

  @ForeignKey(() => Role)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  roleId!: number;

  @ForeignKey(() => Department)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  departmentId!: number | null;

  @Column({
    type: DataType.STRING(50),
    allowNull: true,
  })
  employeeCode!: string | null;

  @Column({
    type: DataType.STRING(100),
    allowNull: true,
  })
  designation!: string | null;

  @Column({
    type: DataType.STRING(500),
    allowNull: true,
  })
  avatar!: string | null;

  @Column({
    type: DataType.ENUM('ACTIVE', 'INACTIVE'),
    allowNull: false,
    defaultValue: 'ACTIVE',
  })
  status!: string;

  @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  lastLogin!: Date | null;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @BelongsTo(() => Role)
  role!: Role;

  @BelongsTo(() => Department)
  department!: Department;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
