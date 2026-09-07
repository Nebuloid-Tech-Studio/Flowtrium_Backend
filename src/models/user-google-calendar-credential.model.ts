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
import { User } from './user.model';

@Table({
  tableName: 'user_google_calendar_credentials',
  timestamps: true,
  indexes: [
    { fields: ['userId', 'organizationId'], unique: true, name: 'user_google_calendar_credentials_user_org_unique' },
    { fields: ['userId'], name: 'user_google_calendar_credentials_user_id_index' },
    { fields: ['organizationId'], name: 'user_google_calendar_credentials_org_id_index' },
  ],
})
export class UserGoogleCalendarCredential extends Model {
  @Column({
    type: DataType.UUID,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  id!: string;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  userId!: number;

  @ForeignKey(() => OrganizationSetting)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  organizationId!: string;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  encryptedAccessToken!: string | null;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  encryptedRefreshToken!: string | null;

  @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  tokenExpiresAt!: Date | null;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  scopes!: string | null;

  @Column({
    type: DataType.STRING(50),
    allowNull: false,
    defaultValue: 'CONNECTED',
  })
  status!: string;

  @BelongsTo(() => User)
  user!: User;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
