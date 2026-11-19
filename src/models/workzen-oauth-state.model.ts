import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/**
 * A pending WorkZen authorisation. Each row is single-use: the callback marks it consumed in one
 * atomic UPDATE, so a replayed or duplicated callback finds nothing to consume.
 */
@Table({
  tableName: 'workzen_oauth_states',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['stateHash'], name: 'workzen_oauth_states_state_hash_unique' },
    { fields: ['expiresAt'], name: 'workzen_oauth_states_expires_at_index' },
  ],
})
export class WorkzenOAuthState extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  /** SHA-256 of the state value. The raw state is never stored. */
  @Column({ type: DataType.STRING(64), allowNull: false })
  stateHash!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  /** PKCE verifier, encrypted with WORKZEN_ENCRYPTION_KEY. */
  @Column({ type: DataType.TEXT, allowNull: false })
  encryptedVerifier!: string;

  @Column({ type: DataType.DATE, allowNull: false })
  expiresAt!: Date;

  @Column({ type: DataType.DATE, allowNull: true })
  consumedAt!: Date | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
