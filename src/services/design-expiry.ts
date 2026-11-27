/** Reading which design files the retention cleanup has removed, so review pages can say so. */
import { Op } from 'sequelize';
import { DesignFileExpiration } from '../models/design-file-expiration.model';

export const FILE_EXPIRED_MESSAGE =
  'This file was removed under the file retention policy. Its review history and feedback are kept.';

/** Version id to the date its file was removed, for those of these versions whose file is gone. */
export async function expiredFileDates(organizationId: string, versionIds: string[]): Promise<Map<string, Date>> {
  if (versionIds.length === 0) return new Map();
  const rows = await DesignFileExpiration.findAll({
    where: { organizationId, versionId: { [Op.in]: versionIds }, status: 'DELETED' },
    attributes: ['versionId', 'expiredAt'],
  });
  return new Map(rows.map((row) => [row.versionId, row.expiredAt as Date]));
}

/** Adds `fileExpiredAt` to version JSON, and takes away the address of a file that no longer exists. */
export async function markExpiredFiles(
  organizationId: string,
  versions: Array<Record<string, unknown> | null | undefined>,
): Promise<void> {
  const present = versions.filter((v): v is Record<string, unknown> => !!v);
  const expired = await expiredFileDates(
    organizationId,
    present.map((v) => v.id as string),
  );
  for (const version of present) {
    const expiredAt = expired.get(version.id as string) ?? null;
    version.fileExpiredAt = expiredAt;
    if (expiredAt) version.url = null;
  }
}
