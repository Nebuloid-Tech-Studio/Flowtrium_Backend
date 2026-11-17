import { requirePermissionOverride } from '../middlewares/permission.middleware';
import { Router } from 'express';
import * as invitationController from '../controllers/invitation.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { rateLimit } from '../middlewares/rate-limit.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  createInvitationValidation,
  invitationIdParam,
  invitationTokenParam,
  acceptInvitationValidation,
} from '../validations/invitation.validation';
import { AccessLevel, Role } from '../types';

const router = Router();

const acceptLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many attempts. Please wait a few minutes and try again.',
});

const sendLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: 'Too many invitations sent. Please try again later.',
});

// Public: used by the invitee, who has no account yet.
router.get('/accept/:token', acceptLimit, invitationTokenParam, validate, invitationController.getByToken);
router.post('/accept', acceptLimit, acceptInvitationValidation, validate, invitationController.accept);

router.use(authenticate, authorize(Role.OWNER, Role.MANAGER));

router.get('/', invitationController.list);
router.get('/roles', invitationController.roles);
router.post('/', requirePermissionOverride('CREATE_USERS', AccessLevel.CREATE_UPDATE), sendLimit, createInvitationValidation, validate, invitationController.create);
router.post('/:id/resend', sendLimit, invitationIdParam, validate, invitationController.resend);
router.delete('/:id', invitationIdParam, validate, invitationController.cancel);

export default router;
