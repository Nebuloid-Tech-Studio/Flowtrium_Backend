import { Readable } from 'stream';
import { StorageProvider, SaveFileInput } from './storage.service';
import * as googleDriveService from './google-drive.service';
import { extractGaxiosDetails } from './google-drive.service';

export interface DriveFileStream {
  stream: Readable;
  mimeType: string;
  fileName: string;
}

/** The private Drive property that records which stored file an upload came from. */
export const DRIVE_UPLOAD_KEY_PROPERTY = 'flowtriumUpload';

export class GoogleDriveStorageProvider implements StorageProvider {
  readonly name = 'google-drive';
  private readonly orgId: string;

  constructor(orgId: string) {
    this.orgId = orgId;
  }

  async save(file: SaveFileInput): Promise<void> {
    await this.saveAndReturnKey(file);
  }

  /**
   * Uploads a file at most once for a key: if an earlier attempt already created it (even one whose answer was lost),
   * that file is returned. A failed search fails the attempt, so it never creates a second copy on a guess.
   */
  async saveOnce(key: string, file: SaveFileInput): Promise<string> {
    const drive = await googleDriveService.getAuthenticatedDriveClient(this.orgId);
    const found = await drive.files.list({
      q: `appProperties has { key='${DRIVE_UPLOAD_KEY_PROPERTY}' and value='${key}' } and trashed = false`,
      fields: 'files(id)',
      spaces: 'drive',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    const existing = found.data.files?.[0]?.id;
    if (existing) return existing;

    const created = await this.saveAndReturnKey({ ...file, idempotencyKey: key });
    if (!created) {
      throw new Error('Unable to upload file to Google Drive');
    }
    return created;
  }

  /**
   * Moves a file to the trash only if Drive shows the tag Flowtrium puts on its own uploads. Returns false, leaving the
   * file alone, when there is no tag or the file cannot be seen (which is also how Drive answers for files this app did
   * not create, so a missing file proves nothing). Other failures are thrown so the removal is retried.
   */
  async trashIfManaged(fileId: string): Promise<boolean> {
    const drive = await googleDriveService.getAuthenticatedDriveClient(this.orgId);
    let found;
    try {
      found = await drive.files.get({ fileId, fields: 'id,appProperties,trashed', supportsAllDrives: true });
    } catch (err) {
      if (extractDriveErrorStatus(err) === 404) return false;
      throw err;
    }
    if (!found.data.appProperties?.[DRIVE_UPLOAD_KEY_PROPERTY]) return false;
    if (!found.data.trashed) {
      await drive.files.update({ fileId, requestBody: { trashed: true }, supportsAllDrives: true });
    }
    return true;
  }

  async saveAndReturnKey(file: SaveFileInput): Promise<string | null> {
    let drive;
    try {
      drive = await googleDriveService.getAuthenticatedDriveClient(this.orgId);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      console.error('[GoogleDrive:file_upload] getAuthenticatedDriveClient failed:', JSON.stringify({
        organizationId: this.orgId,
        message,
      }));
      if (message.includes('disconnected') || message.includes('has an error')) {
        throw err;
      }
      throw new Error('Unable to upload file to Google Drive');
    }

    let parentFolderId: string;
    try {
      if (file.taskContext) {
        parentFolderId = await googleDriveService.resolveTaskUploadFolder(
          this.orgId,
          file.taskContext.taskTitle,
          file.taskContext.projectName,
          file.taskContext.orgName,
        );
      } else {
        parentFolderId = await googleDriveService.ensureFlowtriumRootFolder(this.orgId);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      console.error('[GoogleDrive:file_upload] folder resolution failed:', JSON.stringify({
        organizationId: this.orgId,
        message,
      }));
      if (message.includes('disconnected') || message.includes('has an error')) {
        throw err;
      }
      throw new Error('Unable to create Drive folder structure');
    }

    let response;
    try {
      console.log('[GoogleDrive:file_upload] creating file in folder:', JSON.stringify({
        organizationId: this.orgId,
        parentFolderId,
        fileName: file.originalName,
        mimeType: file.mimeType,
        fileSize: file.fileSize,
        hasTaskContext: !!file.taskContext,
      }));
      response = await drive.files.create({
        requestBody: {
          name: file.originalName,
          parents: [parentFolderId],
          ...(file.idempotencyKey
            ? { appProperties: { [DRIVE_UPLOAD_KEY_PROPERTY]: file.idempotencyKey } }
            : {}),
        },
        media: {
          mimeType: file.mimeType,
          body: Readable.from(file.buffer),
        },
        fields: 'id',
      });
      console.log('[GoogleDrive:file_upload] success:', JSON.stringify({
        driveFileId: response.data.id,
        name: file.originalName,
      }));
    } catch (err) {
      const details = extractGaxiosDetails(err);
      console.error('[GoogleDrive] file_upload failed:', JSON.stringify({
        organizationId: this.orgId,
        parentFolderId,
        fileName: file.originalName,
        mimeType: file.mimeType,
        fileSize: file.fileSize,
        ...details,
      }, null, 2));
      const status = extractDriveErrorStatus(err);
      if (status === 403) {
        throw new Error('Drive file access denied');
      }
      if (status === 404) {
        throw new Error('Drive folder not found');
      }
      throw new Error('Unable to upload file to Google Drive');
    }

    return response.data.id ?? null;
  }

  async remove(storageKey: string): Promise<void> {
    try {
      const drive = await googleDriveService.getAuthenticatedDriveClient(this.orgId);
      await drive.files.delete({ fileId: storageKey });
    } catch {
      // File already deleted or not found
    }
  }

  getPublicUrl(_storageKey: string): string | null {
    return null;
  }

  async getFileStream(fileId: string): Promise<DriveFileStream> {
    console.log('[GoogleDrive:download] starting file download:', JSON.stringify({
      organizationId: this.orgId,
      fileId,
    }));

    let drive;
    try {
      drive = await googleDriveService.getAuthenticatedDriveClient(this.orgId);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      console.error('[GoogleDrive:download] getAuthenticatedDriveClient failed:', message);
      if (message.includes('disconnected') || message.includes('has an error')) {
        throw err;
      }
      throw new Error('Unable to download file from Google Drive');
    }

    let metaResponse;
    try {
      metaResponse = await drive.files.get({
        fileId,
        fields: 'mimeType,name',
      });
      console.log('[GoogleDrive:download] file metadata:', JSON.stringify({
        fileId,
        mimeType: metaResponse.data.mimeType,
        name: metaResponse.data.name,
      }));
    } catch (err) {
      const status = extractDriveErrorStatus(err);
      console.error('[GoogleDrive:download] metadata fetch failed:', JSON.stringify({
        fileId,
        status,
        message: (err as Error).message,
      }));
      if (status === 404) {
        throw new Error('Drive file not found');
      }
      if (status === 403) {
        throw new Error('Drive file access denied');
      }
      throw new Error('Unable to download file from Google Drive');
    }

    let fileResponse;
    try {
      fileResponse = await drive.files.get(
        { fileId, alt: 'media' },
        { responseType: 'stream' },
      );
    } catch (err) {
      const status = extractDriveErrorStatus(err);
      console.error('[GoogleDrive:download] media download failed:', JSON.stringify({
        fileId,
        status,
        message: (err as Error).message,
      }));
      if (status === 404) {
        throw new Error('Drive file not found');
      }
      if (status === 403) {
        throw new Error('Drive file access denied');
      }
      throw new Error('Unable to download file from Google Drive');
    }

    const stream = fileResponse.data as unknown as Readable;
    const mimeType = metaResponse.data.mimeType ?? 'application/octet-stream';
    const fileName = metaResponse.data.name ?? 'download';

    const { Readable: ReadableClass } = await import('stream');
    const isReadable = stream instanceof ReadableClass;
    const hasPipe = typeof (stream as any).pipe === 'function';
    const hasOn = typeof (stream as any).on === 'function';

    console.log('[GoogleDrive:download] stream ready:', JSON.stringify({
      fileId,
      mimeType,
      fileName,
      streamType: typeof stream,
      isReadable,
      hasPipe,
      hasOn,
    }));

    if (!hasPipe) {
      console.error('[GoogleDrive:download] stream.pipe is not a function. Stream type:', typeof stream, 'instanceof Readable:', isReadable);
      throw new Error('Google Drive returned an invalid stream');
    }

    return { stream, mimeType, fileName };
  }
}

function extractDriveErrorStatus(err: unknown): number | undefined {
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj.status === 'number') {
      return obj.status;
    }
    if (obj.errors && Array.isArray(obj.errors) && obj.errors.length > 0) {
      const first = obj.errors[0] as Record<string, unknown>;
      if (typeof first.code === 'number') {
        return first.code;
      }
    }
  }
  return undefined;
}
