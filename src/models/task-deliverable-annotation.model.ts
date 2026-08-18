import {
  Table,
  Column,
  Model,
  DataType,
  CreatedAt,
  UpdatedAt,
  ForeignKey,
  BelongsTo,
} from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { TaskDeliverableVersion } from './task-deliverable-version.model';
import { User } from './user.model';

@Table({
  tableName: 'deliverable_version_annotations',
  timestamps: true,
  indexes: [
    { fields: ['organizationId'], name: 'deliverable_version_annotations_organization_id_index' },
    { fields: ['versionId'], name: 'deliverable_version_annotations_version_id_index' },
    { fields: ['userId'], name: 'deliverable_version_annotations_user_id_index' },
  ],
})
export class DeliverableVersionAnnotation extends Model {
  @Column({
    type: DataType.UUID,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  organizationId!: string;

  @ForeignKey(() => TaskDeliverableVersion)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  versionId!: string;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  userId!: number;

  @Column({
    type: DataType.DOUBLE,
    allowNull: false,
  })
  x!: number;

  @Column({
    type: DataType.DOUBLE,
    allowNull: false,
  })
  y!: number;

  @Column({
    type: DataType.TEXT,
    allowNull: false,
  })
  comment!: string;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @BelongsTo(() => TaskDeliverableVersion)
  version!: TaskDeliverableVersion;

  @BelongsTo(() => User)
  user!: User;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
