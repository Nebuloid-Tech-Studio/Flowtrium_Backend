import { Router } from 'express';
import * as googleDriveController from '../controllers/google-drive.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { Role } from '../types';

const router = Router();

router.post(
  '/connect',
  authenticate,
  authorize(Role.OWNER),
  googleDriveController.isConfigured,
  googleDriveController.connect,
);

router.get(
  '/callback',
  googleDriveController.callback,
);

router.get(
  '/status',
  authenticate,
  googleDriveController.status,
);

router.post(
  '/disconnect',
  authenticate,
  authorize(Role.OWNER),
  googleDriveController.disconnect,
);

export default router;
