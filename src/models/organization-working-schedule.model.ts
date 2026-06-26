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
import { ShiftType } from '../types';

@Table({
  tableName: 'organization_working_schedules',
  timestamps: true,
})
export class OrganizationWorkingSchedule extends Model {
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
    type: DataType.TIME,
    allowNull: false,
  })
  startTime!: string;

  @Column({
    type: DataType.TIME,
    allowNull: false,
  })
  endTime!: string;

  @Column({
    type: DataType.ENUM(...Object.values(ShiftType)),
    allowNull: false,
    defaultValue: ShiftType.CUSTOM,
  })
  shiftType!: ShiftType;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
