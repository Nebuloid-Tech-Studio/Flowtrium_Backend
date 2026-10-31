import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/** When a person last read a Google Chat conversation, for unread badges (Google doesn't provide them). */
@Table({
  tableName: 'chat_reads',
  timestamps: true,
  indexes: [{ name: 'chat_reads_unique', unique: true, fields: ['userId', 'spaceId'] }],
})
export class ChatRead extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  @Column({ type: DataType.STRING(128), allowNull: false })
  spaceId!: string;

  @Column({ type: DataType.DATE, allowNull: false })
  lastReadAt!: Date;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
