import path from 'path';
import { Op } from 'sequelize';
import { ProjectAttachment } from '../models/project-attachment.model';
import { ProjectFileFolder } from '../models/project-file-folder.model';
import { Project } from '../models/project.model';
import { User } from '../models/user.model';
import { Role as RoleEnum } from '../types';
import { canViewProject, staffProjectIds } from './project.service';
import { driveIdOf, getOrganizationStorageProvider, generateStorageKey } from './storage.service';
import { GoogleDriveStorageProvider } from './google-drive-storage.provider';
import { recordActivity } from './activity-event.service';
import { notifyFileShared } from './task-notifications.service';

const USER_ATTRS = ['id', 'name', 'email', 'avatar'];
const FOLDER_NAME_MAX = 100;

export interface AttachmentUpload {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

async function loadProjectForAccess(organizationId: string, projectId: string) {
  const project = await Project.findOne({ where: { id: projectId, organizationId }, attributes: ['id', 'managerId', 'name'] });
  if (!project) throw new Error('Project not found');
  return project;
}

async function loadViewableProject(userRole: RoleEnum, userId: number, organizationId: string, projectId: string) {
  const project = await loadProjectForAccess(organizationId, projectId);
  if (!(await canViewProject(userRole, userId, organizationId, project))) throw new Error('Forbidden');
  return project;
}

/** The Owner and the project's manager may change anything; others only what they created. */
function runsProject(userRole: RoleEnum, userId: number, project: { managerId: number | null }): boolean {
  return userRole === RoleEnum.OWNER || (userRole === RoleEnum.MANAGER && project.managerId === userId);
}

/** The projects whose own files this person may see; null means every project (the Owner). */
export async function viewableProjectIds(userRole: RoleEnum, userId: number, organizationId: string): Promise<string[] | null> {
  if (userRole === RoleEnum.OWNER) return null;
  if (userRole === RoleEnum.MANAGER) {
    const managed = await Project.findAll({ where: { organizationId, managerId: userId }, attributes: ['id'] });
    return managed.map((p) => p.id);
  }
  return staffProjectIds(organizationId, userId);
}

/** Every version of a file shares the id of version 1. */
function groupOf(row: { id: string; versionGroupId: string | null }): string {
  return row.versionGroupId ?? row.id;
}

/** Keeps only the newest version of each file. Rows must be ordered newest version first within a file. */
function latestVersions<T extends ProjectAttachment>(rows: T[]): { latest: T; versionCount: number }[] {
  const byGroup = new Map<string, { latest: T; versionCount: number }>();
  for (const row of rows) {
    const key = groupOf(row);
    const seen = byGroup.get(key);
    if (!seen) byGroup.set(key, { latest: row, versionCount: 1 });
    else {
      seen.versionCount += 1;
      if (row.versionNumber > seen.latest.versionNumber) seen.latest = row;
    }
  }
  return [...byGroup.values()].sort(
    (a, b) => new Date(b.latest.createdAt).getTime() - new Date(a.latest.createdAt).getTime(),
  );
}

function withUrl(record: ProjectAttachment, projectId: string): Record<string, unknown> {
  const json = record.toJSON() as any;
  return { ...json, url: `/api/projects/${projectId}/attachments/${json.id}/download` };
}

async function loadGroup(organizationId: string, projectId: string, attachmentId: string): Promise<ProjectAttachment[]> {
  const record = await ProjectAttachment.findOne({ where: { id: attachmentId, projectId, organizationId } });
  if (!record) throw new Error('Attachment not found');
  const key = groupOf(record);
  return ProjectAttachment.findAll({
    where: { organizationId, projectId, [Op.or]: [{ id: key }, { versionGroupId: key }] },
    order: [['versionNumber', 'DESC']],
  });
}

function canChangeFile(userRole: RoleEnum, userId: number, project: { managerId: number | null }, group: ProjectAttachment[]) {
  return runsProject(userRole, userId, project) || group.some((row) => row.uploadedBy === userId);
}

async function assertFolderInProject(organizationId: string, projectId: string, folderId: string | null | undefined) {
  if (!folderId) return null;
  const folder = await ProjectFileFolder.findOne({ where: { id: folderId, projectId, organizationId }, attributes: ['id'] });
  if (!folder) throw new Error('Folder not found');
  return folder.id;
}

async function storeFile(organizationId: string, file: AttachmentUpload) {
  const storageKey = generateStorageKey(file.originalname);
  const provider = await getOrganizationStorageProvider(organizationId);
  const input = {
    originalName: file.originalname,
    fileName: path.basename(storageKey),
    storageKey,
    mimeType: file.mimetype,
    fileSize: file.size,
    buffer: file.buffer,
  };
  let driveFileId: string | null = null;
  if ('saveAndReturnKey' in provider) {
    driveFileId = await (provider as any).saveAndReturnKey(input);
  } else {
    await provider.save(input);
  }
  return { provider, storageKey, driveFileId };
}

async function createRecord(
  organizationId: string,
  userId: number,
  projectId: string,
  file: AttachmentUpload,
  extra: { folderId: string | null; versionGroupId: string | null; versionNumber: number },
): Promise<ProjectAttachment> {
  const { provider, storageKey, driveFileId } = await storeFile(organizationId, file);
  try {
    return await ProjectAttachment.create({
      organizationId,
      projectId,
      originalName: file.originalname,
      fileName: path.basename(storageKey),
      storageKey: driveFileId || storageKey,
      mimeType: file.mimetype,
      fileSize: file.size,
      uploadedBy: userId,
      driveFileId,
      ...extra,
    });
  } catch (dbError) {
    try {
      await provider.remove(driveFileId || storageKey);
    } catch {
      // Cleanup failure does not mask the original DB error
    }
    throw dbError;
  }
}

/** The project's own files, newest version of each only. */
export async function listProjectAttachments(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
): Promise<Array<Record<string, unknown>>> {
  await loadViewableProject(userRole, userId, organizationId, projectId);

  const rows = await ProjectAttachment.findAll({
    where: { organizationId, projectId },
    include: [{ model: User, as: 'uploader', attributes: USER_ATTRS }],
    order: [['createdAt', 'DESC']],
  });
  return latestVersions(rows).map(({ latest, versionCount }) => ({ ...withUrl(latest, projectId), versionCount }));
}

export async function addProjectAttachment(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
  file: AttachmentUpload,
  folderId?: string | null,
): Promise<Record<string, unknown>> {
  await loadViewableProject(userRole, userId, organizationId, projectId);
  const folder = await assertFolderInProject(organizationId, projectId, folderId);

  const record = await createRecord(organizationId, userId, projectId, file, {
    folderId: folder,
    versionGroupId: null,
    versionNumber: 1,
  });

  void recordActivity({
    organizationId,
    userId,
    action: 'PROJECT_FILE_UPLOADED',
    projectId,
    subject: file.originalname,
    details: { attachmentId: record.id, originalName: file.originalname },
  });
  void notifyFileShared(organizationId, userId, file.originalname, { projectId });

  return withUrl(record, projectId);
}

/** Removes a file with all of its versions. */
export async function deleteProjectAttachment(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
  attachmentId: string,
): Promise<void> {
  const project = await loadProjectForAccess(organizationId, projectId);
  const group = await loadGroup(organizationId, projectId, attachmentId);
  if (!canChangeFile(userRole, userId, project, group)) throw new Error('Forbidden');

  const provider = await getOrganizationStorageProvider(organizationId);
  for (const row of group) {
    if (row.storageKey) {
      try {
        await provider.remove(row.storageKey);
      } catch (err) {
        console.error('Failed to remove a stored project file:', err);
      }
    }
  }
  const originalName = group[0].originalName;
  await ProjectAttachment.destroy({ where: { id: group.map((row) => row.id), organizationId } });

  void recordActivity({
    organizationId,
    userId,
    action: 'PROJECT_FILE_REMOVED',
    projectId,
    subject: originalName,
    details: { attachmentId },
  });
}

export async function downloadProjectAttachment(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
  attachmentId: string,
): Promise<{ stream: import('stream').Readable; mimeType: string; fileName: string } | { filePath: string }> {
  await loadViewableProject(userRole, userId, organizationId, projectId);

  const record = await ProjectAttachment.findOne({ where: { id: attachmentId, projectId, organizationId } });
  if (!record) throw new Error('Attachment not found');

  const driveId = driveIdOf(record);
  if (driveId) {
    const provider = await getOrganizationStorageProvider(organizationId);
    if (provider instanceof GoogleDriveStorageProvider) {
      return provider.getFileStream(driveId);
    }
  }

  if (record.storageKey) {
    const provider = await getOrganizationStorageProvider(organizationId);
    if ('rootDir' in provider) {
      return { filePath: path.join((provider as any).rootDir, record.storageKey) };
    }
  }

  throw new Error('File not available for download');
}

// ---------- Files & Assets: folders, versions, moving ----------

function fileJson(row: ProjectAttachment, projectId: string, versionCount: number, canChange: boolean) {
  const json = row.toJSON() as any;
  return {
    id: json.id,
    originalName: json.originalName,
    mimeType: json.mimeType,
    fileSize: json.fileSize,
    folderId: json.folderId ?? null,
    versionNumber: json.versionNumber ?? 1,
    versionCount,
    uploadedBy: json.uploadedBy,
    uploader: json.uploader ?? null,
    createdAt: json.createdAt,
    downloadUrl: `/api/files-assets/projects/${projectId}/files/${json.id}/download`,
    canChange,
  };
}

/** A project's folders and files (newest version of each) for the Files & Assets page. */
export async function listProjectFiles(userRole: RoleEnum, userId: number, organizationId: string, projectId: string) {
  const project = await loadViewableProject(userRole, userId, organizationId, projectId);
  const manages = runsProject(userRole, userId, project);

  const [folders, rows] = await Promise.all([
    ProjectFileFolder.findAll({
      where: { organizationId, projectId },
      include: [{ model: User, as: 'creator', attributes: ['id', 'name'] }],
      order: [['name', 'ASC']],
    }),
    ProjectAttachment.findAll({
      where: { organizationId, projectId },
      include: [{ model: User, as: 'uploader', attributes: USER_ATTRS }],
    }),
  ]);

  const uploadersByGroup = new Map<string, Set<number>>();
  for (const row of rows) {
    const key = groupOf(row);
    uploadersByGroup.set(key, (uploadersByGroup.get(key) ?? new Set()).add(row.uploadedBy));
  }
  const files = latestVersions(rows).map(({ latest, versionCount }) =>
    fileJson(latest, projectId, versionCount, manages || !!uploadersByGroup.get(groupOf(latest))?.has(userId)),
  );

  return {
    projectName: project.name,
    canManage: manages,
    folders: folders.map((f) => ({
      id: f.id,
      name: f.name,
      createdBy: f.createdBy,
      creatorName: (f as any).creator?.name ?? null,
      fileCount: files.filter((file) => file.folderId === f.id).length,
      createdAt: f.createdAt,
      canChange: manages || f.createdBy === userId,
    })),
    files,
  };
}

/** Every version of one file, newest first. */
export async function listFileVersions(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
  attachmentId: string,
) {
  await loadViewableProject(userRole, userId, organizationId, projectId);
  const group = await loadGroup(organizationId, projectId, attachmentId);
  const uploaders = await User.findAll({ where: { id: [...new Set(group.map((r) => r.uploadedBy))] }, attributes: USER_ATTRS });
  const byId = new Map(uploaders.map((u) => [u.id, u.toJSON()]));
  return group.map((row) => ({
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    fileSize: row.fileSize,
    versionNumber: row.versionNumber,
    uploader: byId.get(row.uploadedBy) ?? null,
    createdAt: row.createdAt,
    downloadUrl: `/api/files-assets/projects/${projectId}/files/${row.id}/download`,
  }));
}

/** Uploads a new version of a file; the older versions are kept. */
export async function uploadFileVersion(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
  attachmentId: string,
  file: AttachmentUpload,
) {
  const project = await loadViewableProject(userRole, userId, organizationId, projectId);
  const group = await loadGroup(organizationId, projectId, attachmentId);
  if (!canChangeFile(userRole, userId, project, group)) throw new Error('Forbidden');

  const newest = group[0];
  const record = await createRecord(organizationId, userId, projectId, file, {
    folderId: newest.folderId,
    versionGroupId: groupOf(newest),
    versionNumber: newest.versionNumber + 1,
  });

  void recordActivity({
    organizationId,
    userId,
    action: 'PROJECT_FILE_VERSION_UPLOADED',
    projectId,
    subject: file.originalname,
    details: { attachmentId: record.id, versionNumber: record.versionNumber },
  });
  void notifyFileShared(organizationId, userId, `${file.originalname} (version ${record.versionNumber})`, { projectId });

  return { id: record.id, versionNumber: record.versionNumber };
}

/** Moves a file (all its versions) into a folder, or to the top level when folderId is null. */
export async function moveProjectFile(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
  attachmentId: string,
  folderId: string | null,
) {
  const project = await loadViewableProject(userRole, userId, organizationId, projectId);
  const group = await loadGroup(organizationId, projectId, attachmentId);
  if (!canChangeFile(userRole, userId, project, group)) throw new Error('Forbidden');
  const target = await assertFolderInProject(organizationId, projectId, folderId);

  await ProjectAttachment.update({ folderId: target }, { where: { id: group.map((r) => r.id), organizationId } });
  return { id: attachmentId, folderId: target };
}

function cleanFolderName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new Error('Folder name is required');
  if (name.length > FOLDER_NAME_MAX) throw new Error('Folder name must be at most 100 characters');
  return name;
}

async function assertNameFree(organizationId: string, projectId: string, name: string, exceptId?: string) {
  const clash = await ProjectFileFolder.findOne({
    where: {
      organizationId,
      projectId,
      name: { [Op.iLike]: name.replace(/[\\%_]/g, '\\$&') },
      ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}),
    },
    attributes: ['id'],
  });
  if (clash) throw new Error('A folder with this name already exists');
}

export async function createFolder(userRole: RoleEnum, userId: number, organizationId: string, projectId: string, rawName: unknown) {
  await loadViewableProject(userRole, userId, organizationId, projectId);
  const name = cleanFolderName(rawName);
  await assertNameFree(organizationId, projectId, name);
  const folder = await ProjectFileFolder.create({ organizationId, projectId, name, createdBy: userId });

  void recordActivity({ organizationId, userId, action: 'PROJECT_FOLDER_CREATED', projectId, subject: name, details: { folderId: folder.id } });
  return { id: folder.id, name: folder.name };
}

async function loadChangeableFolder(userRole: RoleEnum, userId: number, organizationId: string, projectId: string, folderId: string) {
  const project = await loadViewableProject(userRole, userId, organizationId, projectId);
  const folder = await ProjectFileFolder.findOne({ where: { id: folderId, projectId, organizationId } });
  if (!folder) throw new Error('Folder not found');
  if (!runsProject(userRole, userId, project) && folder.createdBy !== userId) throw new Error('Forbidden');
  return folder;
}

export async function renameFolder(
  userRole: RoleEnum,
  userId: number,
  organizationId: string,
  projectId: string,
  folderId: string,
  rawName: unknown,
) {
  const folder = await loadChangeableFolder(userRole, userId, organizationId, projectId, folderId);
  const name = cleanFolderName(rawName);
  await assertNameFree(organizationId, projectId, name, folder.id);
  const before = folder.name;
  await folder.update({ name });

  void recordActivity({
    organizationId,
    userId,
    action: 'PROJECT_FOLDER_RENAMED',
    projectId,
    subject: name,
    details: { folderId, from: before },
  });
  return { id: folder.id, name };
}

/** Deletes a folder; the files in it move to the top level rather than being deleted. */
export async function deleteFolder(userRole: RoleEnum, userId: number, organizationId: string, projectId: string, folderId: string) {
  const folder = await loadChangeableFolder(userRole, userId, organizationId, projectId, folderId);
  const [moved] = await ProjectAttachment.update({ folderId: null }, { where: { organizationId, projectId, folderId } });
  const name = folder.name;
  await folder.destroy();

  void recordActivity({ organizationId, userId, action: 'PROJECT_FOLDER_REMOVED', projectId, subject: name, details: { folderId } });
  return { id: folderId, filesMoved: moved };
}
