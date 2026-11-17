import { Table, Column, Model, DataType, CreatedAt, UpdatedAt, ForeignKey, BelongsTo } from 'sequelize-typescript';
import { OrganizationSetting } from './organization.model';
import { Project } from './project.model';
import { User } from './user.model';

/** A file attached directly to a project (not to one of its tasks). */
@Table({
  tableName: 'project_attachments',
  timestamps: true,
  indexes: [{ fields: ['projectId'], name: 'project_attachments_project_idx' }],
})
export class ProjectAttachment extends Model {
  @Column({ type: DataType.UUID, primaryKey: true, defaultValue: DataType.UUIDV4 })
  id!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({ type: DataType.UUID, allowNull: false })
  organizationId!: string;

  @ForeignKey(() => Project)
  @Column({ type: DataType.UUID, allowNull: false })
  projectId!: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  originalName!: string;

  @Column({ type: DataType.STRING(255), allowNull: true })
  fileName!: string | null;

  @Column({ type: DataType.STRING(500), allowNull: true })
  storageKey!: string | null;

  @Column({ type: DataType.STRING(100), allowNull: true })
  mimeType!: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  fileSize!: number | null;

  @Column({ type: DataType.STRING(255), allowNull: true })
  driveFileId!: string | null;

  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, allowNull: false })
  uploadedBy!: number;

  /** The folder it sits in; null means the top level of the project's files. */
  @Column({ type: DataType.UUID, allowNull: true })
  folderId!: string | null;

  /** The id of version 1 of this file; null on version 1 itself. */
  @Column({ type: DataType.UUID, allowNull: true })
  versionGroupId!: string | null;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 1 })
  versionNumber!: number;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @BelongsTo(() => Project)
  project!: Project;

  @BelongsTo(() => User, 'uploadedBy')
  uploader!: User;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
