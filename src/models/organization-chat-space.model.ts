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

@Table({
  tableName: 'organization_chat_spaces',
  timestamps: true,
  indexes: [
    { fields: ['organizationId'], unique: true, name: 'organization_chat_spaces_organization_id_unique' },
    { fields: ['spaceId'], name: 'organization_chat_spaces_space_id_index' },
  ],
})
export class OrganizationChatSpace extends Model {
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
    type: DataType.STRING(50),
    allowNull: false,
    defaultValue: 'GOOGLE_CHAT',
  })
  provider!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
  })
  spaceId!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  displayName!: string | null;

  @Column({
    type: DataType.STRING(50),
    allowNull: true,
  })
  spaceType!: string | null;

  @Column({
    type: DataType.STRING(50),
    allowNull: false,
    defaultValue: 'ACTIVE',
  })
  spaceState!: string;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
