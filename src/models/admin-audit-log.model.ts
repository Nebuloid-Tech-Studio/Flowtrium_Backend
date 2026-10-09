import { Table, Column, Model, DataType, CreatedAt } from 'sequelize-typescript';

@Table({
  tableName: 'admin_audit_logs',
  timestamps: true,
  updatedAt: false,
})
export class AdminAuditLog extends Model {
  @Column({
    type: DataType.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  })
  id!: number;

  @Column({ type: DataType.STRING(255), allowNull: false })
  actorEmail!: string;

  @Column({ type: DataType.STRING(50), allowNull: false })
  action!: string;

  @Column({ type: DataType.STRING(20), allowNull: false })
  targetType!: string;

  @Column({ type: DataType.STRING(64), allowNull: false })
  targetId!: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  targetName!: string;

  @CreatedAt
  createdAt!: Date;
}