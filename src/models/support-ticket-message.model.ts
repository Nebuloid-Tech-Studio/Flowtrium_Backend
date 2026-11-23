import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/**
 * One message in a support ticket's conversation. The first message is the ticket's description.
 * UNTESTED and INACTIVE: not listed in config/database.ts. Deleted only with its ticket, by an authorized purge.
 * `senderId` has no foreign key, so a deleted user keeps the conversation. The ticket foreign key is
 * ON DELETE RESTRICT (created by the migration), so messages must be deleted before their ticket.
 */
@Table({
  tableName: 'support_ticket_messages',
  timestamps: true,
  indexes: [{ fields: ['ticketId', 'createdAt'], name: 'support_ticket_messages_ticket_created_index' }],
})
export class SupportTicketMessage extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  ticketId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  senderId!: number;

  @Column({ type: DataType.TEXT, allowNull: false })
  message!: string;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
