import { Table, Column, Model, DataType, CreatedAt, UpdatedAt } from 'sequelize-typescript';

/**
 * Organization activity that is not about a single task: sign-ins, project changes,
 * project members and milestones. Task activity stays in task_activity_logs.
 */
@Table({
  tableName: 'activity_events',
  timestamps: true,
  indexes: [
    { name: 'activity_events_org_created', fields: ['organizationId', 'createdAt'] },
    { name: 'activity_events_project', fields: ['projectId'] },
  ],
})
export class ActivityEvent extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  id!: string;

  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  /** Who did it; null for the system. */
  @Column({ type: DataType.INTEGER, allowNull: true })
  userId!: number | null;

  @Column({ type: DataType.STRING(50), allowNull: false })
  action!: string;

  @Column({ type: DataType.UUID, allowNull: true })
  projectId!: string | null;

  /** A readable name of what changed (project name, milestone title, person's name). */
  @Column({ type: DataType.STRING(255), allowNull: true })
  subject!: string | null;

  @Column({ type: DataType.JSONB, allowNull: true })
  details!: Record<string, unknown> | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
