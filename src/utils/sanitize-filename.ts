const MAX_FILENAME_BYTES = 200;

export function sanitizeDownloadFilename(name: string): string {
  let safe = name.replace(/[\r\n]/g, '_');
  safe = safe.replace(/"/g, '_');
  safe = safe.replace(/[^\x20-\x7E\u00C0-\u024F\u0400-\u04FF]/g, '_');
  safe = safe.replace(/_{2,}/g, '_');
  safe = safe.replace(/^_+|_+$/g, '');
  if (!safe) {
    safe = 'download';
  }
  const encoded = Buffer.from(safe, 'utf-8');
  if (encoded.length > MAX_FILENAME_BYTES) {
    const origExt = safe.lastIndexOf('.') > 0 ? safe.substring(safe.lastIndexOf('.')) : '';
    const truncated = encoded.subarray(0, MAX_FILENAME_BYTES - (origExt ? origExt.length + 3 : 0));
    safe = truncated.toString('utf-8');
    if (origExt) {
      safe = safe + '...' + origExt;
    }
  }
  return safe;
}
