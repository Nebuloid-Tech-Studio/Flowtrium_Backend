import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';

export interface StoredFile {
  originalName: string;
  fileName: string;
  storageKey: string;
  mimeType: string;
  fileSize: number;
}

export interface SaveFileInput extends StoredFile {
  buffer: Buffer;
  /** Tags the stored file, where the provider supports it, so a retried upload can find it again. */
  idempotencyKey?: string;
  taskContext?: {
    taskId: string;
    taskTitle: string;
    projectId: string;
    projectName: string;
    orgName: string;
  };
}

/**
 * Storage abstraction. The backend persists only attachment metadata in the
 * database and delegates the actual bytes to a StorageProvider. To move to
 * S3/R2 later, implement a new provider and call `setStorageProvider` at boot —
 * no other code changes are required.
 */
export interface StorageProvider {
  readonly name: string;
  save(file: SaveFileInput): Promise<void>;
  remove(storageKey: string): Promise<void>;
  getPublicUrl?(storageKey: string): string | null;
}

export class LocalStorageProvider implements StorageProvider {
  readonly name = 'local';
  readonly rootDir: string;

  constructor(baseDir?: string) {
    this.rootDir = baseDir || process.env.UPLOAD_DIR || path.resolve(process.cwd(), 'uploads');
  }

  async save(file: SaveFileInput): Promise<void> {
    const absolutePath = path.join(this.rootDir, file.storageKey);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, file.buffer);
  }

  async remove(storageKey: string): Promise<void> {
    try {
      await fs.unlink(path.join(this.rootDir, storageKey));
    } catch {
      // Ignore missing files during cleanup.
    }
  }

  getPublicUrl(storageKey: string): string {
    const base = (
      process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || '4000'}`
    ).replace(/\/+$/, '');
    return `${base}/uploads/${storageKey.split(path.sep).join('/')}`;
  }
}

let provider: StorageProvider = new LocalStorageProvider();

export function getStorageProvider(): StorageProvider {
  return provider;
}

export function setStorageProvider(next: StorageProvider): void {
  provider = next;
}

export function getStaticMountDirectory(): string | null {
  if (provider instanceof LocalStorageProvider) {
    return provider.rootDir;
  }
  return null;
}

export function generateStorageKey(originalName: string): string {
  const ext = path.extname(originalName) || '';
  const base = path.basename(originalName, ext).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'file';
  const id = randomUUID();
  return `${id.slice(0, 2)}/${id.slice(2)}-${base}${ext}`;
}

/**
 * The Google Drive file id of a stored file. Older records kept the Drive id only in storageKey;
 * local keys always contain a folder ("ab/uuid-name.ext") and Drive ids never do.
 */
export function driveIdOf(record: { driveFileId?: string | null; storageKey?: string | null }): string | null {
  if (record.driveFileId) return record.driveFileId;
  if (record.storageKey && !record.storageKey.includes('/')) return record.storageKey;
  return null;
}

export function publicUrlFor(storageKey: string): string | null {
  const p = provider.getPublicUrl;
  return p ? p(storageKey) : null;
}

let organizationProviderCache = new Map<string, StorageProvider>();

export async function getOrganizationStorageProvider(orgId: string): Promise<StorageProvider> {
  if (organizationProviderCache.has(orgId)) {
    return organizationProviderCache.get(orgId)!;
  }

  try {
    const { GoogleDriveStorageProvider } = await import('./google-drive-storage.provider');
    const { getIntegration } = await import('./google-drive.service');
    const { IntegrationStatus } = await import('../types');

    const integration = await getIntegration(orgId);
    if (integration && integration.status === IntegrationStatus.CONNECTED) {
      const driveProvider = new GoogleDriveStorageProvider(orgId);
      organizationProviderCache.set(orgId, driveProvider);
      return driveProvider;
    }
  } catch {
    // Google Drive not available, fall through to global provider
  }

  return provider;
}

export function invalidateOrganizationProvider(orgId: string): void {
  organizationProviderCache.delete(orgId);
}
