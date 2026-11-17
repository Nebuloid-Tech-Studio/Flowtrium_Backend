import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { sendError } from '../utils/response';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

export function uploadSingleFile(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        sendError(res, 'File exceeds the 25MB size limit', 413);
        return;
      }
      sendError(res, err instanceof Error ? err.message : 'File upload failed', 400);
      return;
    }
    next();
  });
}

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

/** One image in the "file" field, at most 2MB (profile pictures, the organization logo). */
export function uploadSingleImage(req: Request, res: Response, next: NextFunction): void {
  imageUpload.single('file')(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        sendError(res, 'The image must be 2MB or smaller', 413);
        return;
      }
      sendError(res, err instanceof Error ? err.message : 'Image upload failed', 400);
      return;
    }
    next();
  });
}
