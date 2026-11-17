import path from 'path';
import { randomUUID } from 'crypto';
import { LocalStorageProvider } from './storage.service';

/**
 * Small public images (profile pictures, organization logos). They are kept on this server,
 * never in Google Drive, so they show even when Drive is not connected, and are served from
 * /uploads like other locally stored files.
 */
const storage = new LocalStorageProvider();

export interface ImageUpload {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** The real type, read from the file's first bytes (the name and browser-given type can lie). */
function imageExtension(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Saves the image under `folder` and returns its public URL. */
export async function saveImage(folder: 'avatars' | 'logos', file: ImageUpload | undefined): Promise<string> {
  if (!file) throw new Error('Choose an image to upload');
  const ext = imageExtension(file.buffer);
  if (!ext) throw new Error('The image must be a PNG, JPG or WebP file');
  const storageKey = `${folder}/${randomUUID()}.${ext}`;
  await storage.save({
    originalName: file.originalname,
    fileName: path.basename(storageKey),
    storageKey,
    mimeType: file.mimetype,
    fileSize: file.size,
    buffer: file.buffer,
  });
  return `/api/public-images/${storageKey}`;
}

/** Deletes an image saved by saveImage. URLs that point anywhere else are left alone. */
export async function removeImage(url: string | null | undefined): Promise<void> {
  if (!url) return;
  const match = url.match(/\/(?:uploads|api\/public-images)\/((?:avatars|logos)\/[0-9a-f-]{36}\.(?:png|jpg|webp))$/i);
  if (!match) return;
  await storage.remove(match[1]);
}
