import fs from 'fs';
import path from 'path';
import archiver, { type Archiver, type ArchiverError } from 'archiver';
import type { Response } from 'express';
import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { getStorageProvider, LocalStorageProvider } from './storage.service';
import { isPrivateKey, privatePathOf } from './design-storage';

type Row = Record<string, unknown>;

interface StoredFileRow {
  id: string | number;
  storageKey: string;
  originalName: string | null;
}

// Passwords, tokens and reset links are deliberately left out of every export.
const USER_COLUMNS =
  '"id", "firstName", "lastName", "name", "email", "phoneNumber", "designation", "employeeCode", "status", "roleId", "departmentId", "lastLogin", "createdAt"';

const ATTACHMENT_COLUMNS =
  '"id", "taskId", "originalName", "mimeType", "fileSize", "url", "attachmentType", "uploadedBy", "createdAt"';

// Unsubmitted drafts are private to their author, so an organization export leaves them out. A personal export
// includes the person's own drafts.
const SUBMITTED_ONLY = `"approvalStatus" IS DISTINCT FROM 'DRAFT'`;
const NOT_DRAFT_ONLY = `(d."latestVersionNumber" IS NOT NULL OR NOT EXISTS (
  SELECT 1 FROM "task_deliverable_versions" v WHERE v."deliverableId" = d."id"))`;

const VERSION_COLUMNS =
  '"id", "deliverableId", "versionNumber", "deliveryType", "originalName", "mimeType", "fileSize", "url", "approvalStatus", "submittedBy", "submittedAt", "decidedBy", "decisionComment", "decidedAt", "uploadedBy", "createdAt"';

async function select(sql: string, replacements: Record<string, unknown>): Promise<Row[]> {
  return sequelize.query<Row>(sql, { replacements, type: QueryTypes.SELECT });
}

async function selectFiles(sql: string, replacements: Record<string, unknown>): Promise<StoredFileRow[]> {
  return sequelize.query<StoredFileRow>(sql, { replacements, type: QueryTypes.SELECT });
}

function safeName(name: string): string {
  return path.basename(name).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';
}

function startZip(res: Response, downloadName: string): Archiver {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName(downloadName)}"`);

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', (err: ArchiverError) => {
    console.error('Data export failed:', err);
    res.destroy(err);
  });
  archive.pipe(res);
  return archive;
}

function addJson(archive: Archiver, name: string, data: unknown): void {
  archive.append(JSON.stringify(data, null, 2), { name });
}

/** Adds files kept on the server disk; files stored in Google Drive are already the customer's. */
function addStoredFiles(archive: Archiver, files: StoredFileRow[], folder: string): void {
  const storage = getStorageProvider();
  if (!(storage instanceof LocalStorageProvider)) return;

  const root = path.resolve(storage.rootDir);
  for (const file of files) {
    // Which rows may be exported is decided by the query; this only finds the file.
    const isPrivate = isPrivateKey(file.storageKey);
    const absolute = isPrivate ? privatePathOf(file.storageKey) : path.resolve(root, file.storageKey);
    // Never read outside the uploads folder, whatever the stored key says.
    if ((!isPrivate && !absolute.startsWith(root + path.sep)) || !fs.existsSync(absolute)) continue;
    archive.file(absolute, { name: `${folder}/${file.id}-${safeName(file.originalName || 'file')}` });
  }
}

const DISK_FILES_WHERE = '"storageKey" IS NOT NULL AND "driveFileId" IS NULL';

export async function streamOrganizationExport(organizationId: string, organizationName: string, res: Response) {
  const p = { id: organizationId };

  const [organization] = await select(
    'SELECT "id", "companyName", "legalCompanyName", "websiteUrl", "gstNumber", "vatNumber", "businessAddress", "createdAt" FROM "organization_settings" WHERE "id" = :id',
    p,
  );
  const sections: Array<[string, Row[]]> = [
    ['attendance-sessions.json', await select('SELECT * FROM "attendance_sessions" WHERE "organizationId" = :id ORDER BY "startedAt"', p)],
    ['attendance-breaks.json', await select('SELECT b.* FROM "attendance_breaks" b JOIN "attendance_sessions" s ON s."id" = b."sessionId" WHERE s."organizationId" = :id', p)],
    ['attendance-devices.json', await select('SELECT "id", "name", "deviceType", "isActive", "revokedAt", "createdAt" FROM "device_agents" WHERE "organizationId" = :id', p)],
    ['users.json', await select(`SELECT ${USER_COLUMNS} FROM "users" WHERE "organizationId" = :id ORDER BY "id"`, p)],
    ['departments.json', await select('SELECT * FROM "departments" WHERE "organizationId" = :id ORDER BY "id"', p)],
    ['projects.json', await select('SELECT * FROM "projects" WHERE "organizationId" = :id ORDER BY "createdAt"', p)],
    ['project-members.json', await select('SELECT * FROM "project_members" WHERE "organizationId" = :id', p)],
    ['tasks.json', await select('SELECT * FROM "tasks" WHERE "organizationId" = :id ORDER BY "createdAt"', p)],
    ['task-comments.json', await select('SELECT * FROM "task_comments" WHERE "organizationId" = :id ORDER BY "createdAt"', p)],
    ['task-attachments.json', await select(`SELECT ${ATTACHMENT_COLUMNS} FROM "task_attachments" WHERE "organizationId" = :id`, p)],
    ['deliverables.json', await select(`SELECT * FROM "task_deliverables" d WHERE d."organizationId" = :id AND ${NOT_DRAFT_ONLY}`, p)],
    ['deliverable-versions.json', await select(`SELECT ${VERSION_COLUMNS} FROM "task_deliverable_versions" WHERE "organizationId" = :id AND ${SUBMITTED_ONLY}`, p)],
  ];
  const attachmentFiles = await selectFiles(
    `SELECT "id", "storageKey", "originalName" FROM "task_attachments" WHERE "organizationId" = :id AND ${DISK_FILES_WHERE}`,
    p,
  );
  const versionFiles = await selectFiles(
    `SELECT "id", "storageKey", "originalName" FROM "task_deliverable_versions" WHERE "organizationId" = :id AND ${SUBMITTED_ONLY} AND ${DISK_FILES_WHERE}`,
    p,
  );

  const archive = startZip(res, `flowtrium-${organizationName}-export.zip`);
  addJson(archive, 'organization.json', organization ?? null);
  for (const [name, rows] of sections) addJson(archive, name, rows);
  addStoredFiles(archive, attachmentFiles, 'files/attachments');
  addStoredFiles(archive, versionFiles, 'files/deliverables');
  await archive.finalize();
}

export async function streamUserExport(userId: number, userEmail: string, res: Response) {
  const p = { id: userId };

  const [profile] = await select(`SELECT ${USER_COLUMNS} FROM "users" WHERE "id" = :id`, p);
  const sections: Array<[string, Row[]]> = [
    ['attendance-sessions.json', await select('SELECT * FROM "attendance_sessions" WHERE "employeeId" = :id ORDER BY "startedAt"', p)],
    ['attendance-breaks.json', await select('SELECT b.* FROM "attendance_breaks" b JOIN "attendance_sessions" s ON s."id" = b."sessionId" WHERE s."employeeId" = :id', p)],
    ['tasks.json', await select('SELECT * FROM "tasks" WHERE "assigneeId" = :id OR "createdBy" = :id ORDER BY "createdAt"', p)],
    ['task-comments.json', await select('SELECT * FROM "task_comments" WHERE "userId" = :id ORDER BY "createdAt"', p)],
    ['task-attachments.json', await select(`SELECT ${ATTACHMENT_COLUMNS} FROM "task_attachments" WHERE "uploadedBy" = :id`, p)],
    ['deliverable-versions.json', await select(`SELECT ${VERSION_COLUMNS} FROM "task_deliverable_versions" WHERE "uploadedBy" = :id`, p)],
  ];
  const attachmentFiles = await selectFiles(
    `SELECT "id", "storageKey", "originalName" FROM "task_attachments" WHERE "uploadedBy" = :id AND ${DISK_FILES_WHERE}`,
    p,
  );
  const versionFiles = await selectFiles(
    `SELECT "id", "storageKey", "originalName" FROM "task_deliverable_versions" WHERE "uploadedBy" = :id AND ${DISK_FILES_WHERE}`,
    p,
  );

  const archive = startZip(res, `flowtrium-${userEmail}-export.zip`);
  addJson(archive, 'profile.json', profile ?? null);
  for (const [name, rows] of sections) addJson(archive, name, rows);
  addStoredFiles(archive, attachmentFiles, 'files/attachments');
  addStoredFiles(archive, versionFiles, 'files/deliverables');
  await archive.finalize();
}
