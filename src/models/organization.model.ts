import {
  Table,
  Column,
  Model,
  DataType,
  CreatedAt,
  UpdatedAt,
  HasOne,
  HasMany,
} from 'sequelize-typescript';
import { OrganizationWorkingSchedule } from './organization-working-schedule.model';
import { OrganizationNonWorkingDay } from './organization-non-working-day.model';
import { OrganizationHoliday } from './organization-holiday.model';
import { User } from './user.model';

@Table({
  tableName: 'organization_settings',
  timestamps: true,
})

export class OrganizationSetting extends Model {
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
  companyName!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  legalCompanyName!: string | null;

  @Column({
    type: DataType.STRING(500),
    allowNull: true,
  })
  websiteUrl!: string | null;

  @Column({
    type: DataType.STRING(50),
    allowNull: true,
  })
  gstNumber!: string | null;

  @Column({
    type: DataType.STRING(50),
    allowNull: true,
  })
  vatNumber!: string | null;

  @Column({
    type: DataType.TEXT,
    allowNull: false,
  })
  businessAddress!: string;

  @HasOne(() => OrganizationWorkingSchedule)
  workingSchedule!: OrganizationWorkingSchedule;

  @HasMany(() => OrganizationNonWorkingDay)
  nonWorkingDays!: OrganizationNonWorkingDay[];

  @HasMany(() => OrganizationHoliday)
  holidays!: OrganizationHoliday[];

  @HasMany(() => User)
  users!: User[];

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
