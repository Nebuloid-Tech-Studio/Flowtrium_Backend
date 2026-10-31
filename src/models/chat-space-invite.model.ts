import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/**
 * Someone added to a Google Chat space made in Flowtrium. With personal Google accounts they are
 * only invited until they accept in Google Chat, and Google doesn't list invited spaces, so this
 * is how Flowtrium can still show the invitation.
 */
@Table({
  tableName: 'chat_space_invites',
  timestamps: true,
  indexes: [{ name: 'chat_space_invites_unique', unique: true, fields: ['spaceId', 'userId'] }],
})
export class ChatSpaceInvite extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.STRING(128), allowNull: false })
  spaceId!: string;

  @Column({ type: DataType.STRING(128), allowNull: false })
  displayName!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  invitedBy!: number;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
