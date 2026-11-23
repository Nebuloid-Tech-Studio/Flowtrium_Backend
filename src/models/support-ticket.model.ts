import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

export enum SupportTicketCategory {
  TECHNICAL_ISSUE = 'TECHNICAL_ISSUE',
  ACCOUNT_ACCESS = 'ACCOUNT_ACCESS',
  WORKZEN = 'WORKZEN',
  BILLING = 'BILLING',
  OTHER = 'OTHER',
}

export enum SupportTicketStatus {
  OPEN = 'OPEN',
  IN_PROGRESS = 'IN_PROGRESS',
  WAITING_FOR_CUSTOMER = 'WAITING_FOR_CUSTOMER',
  RESOLVED = 'RESOLVED',
  CLOSED = 'CLOSED',
}

export enum SupportTicketPriority {
  NORMAL = 'NORMAL',
}

/**
 * An organization's support request. UNTESTED and INACTIVE: not listed in config/database.ts.
 * Rows are history: deleted only by an authorized organization purge, which must delete messages first.
 *
 * `createdBy` and `assignedTo` are plain user ids with no foreign key, so a deleted user does not erase the
 * ticket. The organization foreign key is ON DELETE RESTRICT (created by the migration, not declared here).
 */
@Table({
  tableName: 'support_tickets',
  timestamps: true,
  indexes: [
    { fields: ['organizationId', 'updatedAt'], name: 'support_tickets_org_updated_index' },
    { fields: ['organizationId', 'createdBy'], name: 'support_tickets_org_creator_index' },
    { fields: ['status'], name: 'support_tickets_status_index' },
    { fields: ['category'], name: 'support_tickets_category_index' },
  ],
})
export class SupportTicket extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  createdBy!: number;

  @Column({ type: DataType.INTEGER, allowNull: true })
  assignedTo!: number | null;

  @Column({ type: DataType.STRING(32), allowNull: false })
  category!: SupportTicketCategory;

  @Column({ type: DataType.STRING(150), allowNull: false })
  subject!: string;

  @Column({ type: DataType.STRING(16), allowNull: false, defaultValue: SupportTicketStatus.OPEN })
  status!: SupportTicketStatus;

  @Column({ type: DataType.STRING(16), allowNull: false, defaultValue: SupportTicketPriority.NORMAL })
  priority!: SupportTicketPriority;

  @Column({ type: DataType.DATE, allowNull: true })
  resolvedAt!: Date | null;

  @Column({ type: DataType.DATE, allowNull: true })
  closedAt!: Date | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
