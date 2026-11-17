import { Router } from 'express';
import { uploadSingleImage } from '../middlewares/upload.middleware';
import * as authController from '../controllers/auth.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { rateLimit } from '../middlewares/rate-limit.middleware';

const router = Router();

const credentialLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many attempts. Please wait a few minutes and try again.',
});

const superAdminLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many attempts. Please wait 15 minutes and try again.',
});
const resetRequestLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many reset requests. Please wait 15 minutes and try again.',
});


router.post('/signin', credentialLimit, authController.signin);
router.post('/superadmin-signin', superAdminLimit, authController.superAdminSignin);
router.post('/refresh', authController.refresh);
router.post('/logout', authenticate, authController.logout);
router.post('/set-password', credentialLimit, authController.setPassword);
router.get('/me', authenticate, authController.getCurrentUser);
router.put('/profile', authenticate, authController.updateProfile);
router.post('/profile/avatar', authenticate, uploadSingleImage, authController.uploadAvatar);
router.delete('/profile/avatar', authenticate, authController.removeAvatar);
router.post('/forgot-password', resetRequestLimit, authController.forgotPassword);
router.post('/change-password', authenticate, credentialLimit, authController.changePassword);

export default router;
