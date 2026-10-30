import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/** How many hours a week a person is available for work. People without a row count as 40. */
@Table({ tableName: 'user_capacities', timestamps: true })
export class UserCapacity extends Model {
  @Column({ type: DataType.INTEGER, primaryKey: true })
  userId!: number;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 40 })
  weeklyHours!: number;

  @Column({ type: DataType.INTEGER, allowNull: true })
  updatedBy!: number | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
