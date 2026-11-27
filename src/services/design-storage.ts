/**
 * Private storage for design files.
 *
 * Every design upload is a draft, so its file is written here and nowhere else: never to Google Drive and never to a
 * publicly served folder. A key starting with "private/" is reachable only through the signed-in download route, which
 * checks who is asking. After submission the file may be copied to Google Drive (design-drive-sync.service); until
 * that succeeds, and for organizations without Drive, it stays here.
 *
 * The default folder is ".private" inside the uploads folder, so it is kept and backed up with the other uploads.
 * Static serving ignores dot folders. A web server that serves the uploads folder itself must also refuse it, or
 * PRIVATE_UPLOAD_DIR must point outside the uploads folder.
 */
import fs from 'fs/promises';
import path from 'path';
import { Op } from 'sequelize';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { LocalStorageProvider, generateStorageKey, getOrganizationStorageProvider } from './storage.service';

export const PRIVATE_KEY_PREFIX = 'private/';

export function isPrivateKey(storageKey: string | null | undefined): boolean {
  return !!storageKey && storageKey.startsWith(PRIVATE_KEY_PREFIX);
}

export function privateRoot(): string {
  return path.resolve(process.env.PRIVATE_UPLOAD_DIR || path.join(new LocalStorageProvider().rootDir, '.private'));
}

/** Where a private file is on disk. Refuses any key that would lead outside the private folder. */
export function privatePathOf(storageKey: string): string {
  const root = privateRoot();
  const absolute = path.resolve(root, storageKey.slice(PRIVATE_KEY_PREFIX.length));
  if (!isPrivateKey(storageKey) || !absolute.startsWith(root + path.sep)) {
    throw new Error('File not available for download');
  }
  return absolute;
}

export async function savePrivateFile(file: { originalname: string; buffer: Buffer }): Promise<string> {
  const storageKey = PRIVATE_KEY_PREFIX + generateStorageKey(file.originalname).split(path.sep).join('/');
  const absolute = privatePathOf(storageKey);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  await fs.writeFile(absolute, file.buffer);
  return storageKey;
}

export async function removePrivateFile(storageKey: string): Promise<void> {
  try {
    await fs.unlink(privatePathOf(storageKey));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('Failed to remove a private design file:', err);
    }
  }
}

export interface StoredDesignFile {
  storageKey: string | null;
  driveFileId: string | null;
}

/**
 * Removes the stored files of deleted versions. A file another version still points to is kept: an integrated copy
 * shares its source's file. Call only after the deletion has committed.
 */
export async function removeUnreferencedDesignFiles(organizationId: string, removed: StoredDesignFile[]): Promise<void> {
  const keys = [
    ...new Set(
      removed
        .map((v) => v.driveFileId || v.storageKey)
        .filter((k): k is string => typeof k === 'string' && k.length > 0),
    ),
  ];
  if (keys.length === 0) return;
  const stillUsed = await TaskDeliverableVersion.findAll({
    where: { organizationId, [Op.or]: [{ storageKey: { [Op.in]: keys } }, { driveFileId: { [Op.in]: keys } }] },
    attributes: ['storageKey', 'driveFileId'],
  });
  const inUse = new Set(stillUsed.flatMap((v) => [v.storageKey, v.driveFileId]));
  for (const key of keys) {
    if (inUse.has(key)) continue;
    try {
      if (isPrivateKey(key)) {
        await removePrivateFile(key);
      } else {
        await (await getOrganizationStorageProvider(organizationId)).remove(key);
      }
    } catch (err) {
      console.error('Failed to remove a design file:', err);
    }
  }
}
