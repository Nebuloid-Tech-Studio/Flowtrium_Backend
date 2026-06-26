import { Router } from 'express';
import * as authController from '../controllers/auth.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  signupValidation,
  signinValidation,
  refreshValidation,
} from '../validations/auth.validation';

const router = Router();

router.post('/signup', signupValidation, validate, authController.signup);
router.post('/signin', signinValidation, validate, authController.signin);
router.post('/refresh', refreshValidation, validate, authController.refresh);
router.post('/logout', authenticate, authController.logout);
router.get('/me', authenticate, authController.me);
router.patch('/me', authenticate, authController.updateProfile);

export default router;
