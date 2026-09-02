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
import { IntegrationProvider, IntegrationStatus, DriveType } from '../types';

@Table({
  tableName: 'organization_integrations',
  timestamps: true,
  indexes: [
    { fields: ['organizationId'], name: 'organization_integrations_organization_id_index' },
    { fields: ['status'], name: 'organization_integrations_status_index' },
  ],
})
export class OrganizationIntegration extends Model {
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

  @Column({
    type: DataType.ENUM(...Object.values(IntegrationProvider)),
    allowNull: false,
  })
  provider!: IntegrationProvider;

  @Column({
    type: DataType.ENUM(...Object.values(IntegrationStatus)),
    allowNull: false,
    defaultValue: IntegrationStatus.PENDING,
  })
  status!: IntegrationStatus;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  displayName!: string | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  connectedByUserId!: number | null;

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
    type: DataType.ENUM(...Object.values(DriveType)),
    allowNull: true,
  })
  driveType!: DriveType | null;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  driveId!: string | null;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  rootFolderId!: string | null;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  lastError!: string | null;

  @BelongsTo(() => OrganizationSetting, 'organizationId')
  organization!: OrganizationSetting;

  @BelongsTo(() => User, 'connectedByUserId')
  connectedByUser!: User | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
