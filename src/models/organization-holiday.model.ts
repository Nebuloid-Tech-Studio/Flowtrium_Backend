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
import { HolidayType } from '../types';

@Table({
  tableName: 'organization_holidays',
  timestamps: true,
})
export class OrganizationHoliday extends Model {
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

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
  })
  name!: string;

  @Column({
    type: DataType.DATEONLY,
    allowNull: false,
  })
  holidayDate!: string;

  @Column({
    type: DataType.ENUM(...Object.values(HolidayType)),
    allowNull: false,
    defaultValue: HolidayType.PUBLIC,
  })
  holidayType!: HolidayType;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  description!: string | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
