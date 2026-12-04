import { Router } from "express";
import * as googleChatController from "../controllers/google-chat.controller";
import { authenticate } from "../middlewares/auth.middleware";
import * as conversationsController from "../controllers/google-chat-conversations.controller";
import { uploadSingleFile } from "../middlewares/upload.middleware";

const router = Router();

router.post(
  "/connect",
  authenticate,
  googleChatController.isConfigured,
  googleChatController.connect,
);

router.get("/callback", googleChatController.callback);

router.get("/status", authenticate, googleChatController.status);

router.post("/disconnect", authenticate, googleChatController.disconnect);

router.post("/initialize", authenticate, googleChatController.initialize);

router.get("/messages", authenticate, googleChatController.listMessages);

router.post("/messages", authenticate, googleChatController.sendMessage);

router.post("/members", authenticate, googleChatController.ensureMembership);

router.get("/members", authenticate, googleChatController.listMembers);
router.get("/conversations", authenticate, conversationsController.list);
router.post(
  "/conversations/direct",
  authenticate,
  conversationsController.openDirectMessage,
);
router.post(
  "/conversations/spaces",
  authenticate,
  conversationsController.createSpace,
);
router.get(
  "/conversations/:spaceId/members",
  authenticate,
  conversationsController.listMembers,
);
router.get(
  "/conversations/:spaceId/messages",
  authenticate,
  conversationsController.listMessages,
);
router.post(
  "/conversations/:spaceId/messages",
  authenticate,
  uploadSingleFile,
  conversationsController.sendMessage,
);
router.get(
  "/conversations/:spaceId/attachments",
  authenticate,
  conversationsController.downloadAttachment,
);
router.get("/colleagues", authenticate, conversationsController.listColleagues);
router.get("/unread", authenticate, conversationsController.unread);
router.post(
  "/conversations/:spaceId/read",
  authenticate,
  conversationsController.markRead,
);

export default router;
