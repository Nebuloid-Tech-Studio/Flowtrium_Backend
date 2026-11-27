import path from 'path';
import { NextFunction, Request, Response } from 'express';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { isDraft } from '../services/design-visibility';
import { privateRoot } from '../services/design-storage';
import { LocalStorageProvider } from '../services/storage.service';

/** The storage key a static request names, written the way keys are stored. Null for a path that cannot be read. */
export function storageKeyOf(requestPath: string): string | null {
  try {
    return path.posix.normalize(decodeURIComponent(requestPath).replace(/\\/g, '/')).replace(/^\/+/, '');
  } catch {
    return null;
  }
}

/**
 * Local uploads are also served as static files, which skips every permission check. A file that belongs only to
 * unsubmitted drafts is not served here; its author opens it through the signed-in download route. A file that a
 * submitted version also uses (an integrated copy shares its source's file) stays available as before.
 */
export async function draftUploadGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = storageKeyOf(req.path);
  if (key === null) {
    res.status(404).end();
    return;
  }
  // The private design folder is never served as a static file, wherever it has been configured to be.
  const requested = path.resolve(new LocalStorageProvider().rootDir, key);
  if (requested === privateRoot() || requested.startsWith(privateRoot() + path.sep)) {
    res.status(404).end();
    return;
  }
  try {
    const versions = await TaskDeliverableVersion.findAll({
      where: { storageKey: key },
      attributes: ['approvalStatus'],
    });
    if (versions.length > 0 && versions.every((version) => isDraft(version))) {
      res.status(404).end();
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}
