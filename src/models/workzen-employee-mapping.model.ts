import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

export enum WorkzenMappingStatus {
  SUGGESTED = 'SUGGESTED',
  CONFIRMED = 'CONFIRMED',
  NEEDS_REVIEW = 'NEEDS_REVIEW',
  UNMATCHED = 'UNMATCHED',
}

export enum WorkzenMappingMethod {
  VERIFIED_EMAIL = 'VERIFIED_EMAIL',
  MANUAL = 'MANUAL',
}

/**
 * Links a Flowtrium user to a WorkZen employee inside one connection. Mapping never changes
 * roles, permissions, email addresses or credentials on either side.
 */
@Table({
  tableName: 'workzen_employee_mappings',
  timestamps: true,
  indexes: [
    // One WorkZen employee can be mapped to at most one Flowtrium user per connection.
    { unique: true, fields: ['connectionId', 'workzenEmployeeId'], name: 'workzen_mappings_employee_unique' },
    // One Flowtrium user has at most one mapping per connection.
    { unique: true, fields: ['connectionId', 'userId'], name: 'workzen_mappings_user_unique' },
    { fields: ['organizationId'], name: 'workzen_mappings_organization_id_index' },
  ],
})
export class WorkzenEmployeeMapping extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  connectionId!: string;

  @Column({ type: DataType.INTEGER, allowNull: true })
  userId!: number | null;

  @Column({ type: DataType.STRING(255), allowNull: true })
  workzenEmployeeId!: string | null;

  @Column({ type: DataType.STRING(32), allowNull: false, defaultValue: WorkzenMappingStatus.NEEDS_REVIEW })
  status!: WorkzenMappingStatus;

  @Column({ type: DataType.STRING(32), allowNull: true })
  method!: WorkzenMappingMethod | null;

  @Column({ type: DataType.DATE, allowNull: true })
  confirmedAt!: Date | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  confirmedByUserId!: number | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
