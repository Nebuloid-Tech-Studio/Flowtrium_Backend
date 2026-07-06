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
    type: DataType.STRING(500),
    allowNull: true,
  })
  description!: string | null;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @HasMany(() => User)
  users!: User[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
