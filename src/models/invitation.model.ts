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
import { Role } from './role.model';
import { User } from './user.model';

@Table({
  tableName: 'invitations',
  timestamps: true,
})
export class Invitation extends Model {
  @Column({
    type: DataType.UUID,
    defaultValue: DataType.UUIDV4,
    primaryKey: true,
  })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  email!: string;

  @ForeignKey(() => Role)
  @Column({ type: DataType.INTEGER, allowNull: false })
  roleId!: number;

  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, allowNull: true })
  invitedBy!: number | null;

  // Only a hash is stored, so a database leak does not expose usable invite links.
  @Column({ type: DataType.STRING(64), allowNull: false, unique: true })
  tokenHash!: string;

  @Column({ type: DataType.DATE, allowNull: false })
  expiresAt!: Date;

  @Column({
    type: DataType.STRING(10),
    allowNull: false,
    defaultValue: 'PENDING',
    validate: { isIn: [['PENDING', 'ACCEPTED', 'CANCELLED']] },
  })
  status!: string;

  @Column({ type: DataType.DATE, allowNull: true })
  acceptedAt!: Date | null;

  @BelongsTo(() => OrganizationSetting, { onDelete: 'CASCADE' })
  organization!: OrganizationSetting;

  @BelongsTo(() => Role)
  role!: Role;

  @BelongsTo(() => User, { foreignKey: 'invitedBy', onDelete: 'SET NULL' })
  inviter!: User | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
