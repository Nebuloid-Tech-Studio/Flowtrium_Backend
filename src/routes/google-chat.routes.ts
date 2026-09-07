import { Router } from 'express';
import * as googleChatController from '../controllers/google-chat.controller';
import { authenticate } from '../middlewares/auth.middleware';

const router = Router();

router.post(
  '/connect',
  authenticate,
  googleChatController.isConfigured,
  googleChatController.connect,
);

router.get(
  '/callback',
  googleChatController.callback,
);

router.get(
  '/status',
  authenticate,
  googleChatController.status,
);

router.post(
  '/disconnect',
  authenticate,
  googleChatController.disconnect,
);

router.post(
  '/initialize',
  authenticate,
  googleChatController.initialize,
);

router.get(
  '/messages',
  authenticate,
  googleChatController.listMessages,
);

router.post(
  '/messages',
  authenticate,
  googleChatController.sendMessage,
);

router.post(
  '/members',
  authenticate,
  googleChatController.ensureMembership,
);

router.get(
  '/members',
  authenticate,
  googleChatController.listMembers,
);

export default router;
