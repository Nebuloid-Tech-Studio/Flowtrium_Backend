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

// Google does not reliably say who the other person in a personal chat is, so Flowtrium records
// which two colleagues each personal chat belongs to. The pair is stored lowest user id first.
@Table({
  tableName: 'chat_direct_conversations',
  timestamps: true,
  indexes: [{ name: 'chat_direct_conversations_pair', unique: true, fields: ['organizationId', 'userLowId', 'userHighId'] }],
})
export class ChatDirectConversation extends Model {
  @Column({
    type: DataType.UUID,
    defaultValue: DataType.UUIDV4,
    primaryKey: true,
  })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  userLowId!: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  userHighId!: number;

  @Column({ type: DataType.STRING(128), allowNull: false })
  spaceId!: string;

  @BelongsTo(() => OrganizationSetting, { onDelete: 'CASCADE' })
  organization!: OrganizationSetting;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
