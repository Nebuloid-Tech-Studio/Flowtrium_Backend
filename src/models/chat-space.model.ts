import {
  Table,
  Column,
  Model,
  DataType,
  ForeignKey,
  BelongsTo,
  CreatedAt,
  UpdatedAt,
} from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';

// Spaces created from Flowtrium. A person's Google account can hold any number of other
// conversations; only the ones recorded here (and personal chats with colleagues) are shown.
@Table({
  tableName: 'chat_spaces',
  timestamps: true,
  indexes: [{ name: 'chat_spaces_org_space', unique: true, fields: ['organizationId', 'spaceId'] }],
})
export class ChatSpace extends Model {
  @Column({
    type: DataType.UUID,
    defaultValue: DataType.UUIDV4,
    primaryKey: true,
  })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.STRING(128), allowNull: false })
  spaceId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  createdBy!: number;

  @BelongsTo(() => OrganizationSetting, { onDelete: 'CASCADE' })
  organization!: OrganizationSetting;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
