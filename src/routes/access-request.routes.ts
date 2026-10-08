import { Router } from 'express';
import * as accessRequestController from '../controllers/access-request.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { rateLimit } from '../middlewares/rate-limit.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  requestAccessValidation,
  requestIdParam,
  listAccessRequestsValidation,
  rejectAccessValidation,
} from '../validations/access-request.validation';
import { Role } from '../types';

const router = Router();

const superAdminOnly = [authenticate, authorize(Role.SUPER_ADMIN)];

const requestAccessLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: 'Too many access requests. Please try again later.',
});

router.post('/request-access', requestAccessLimit, requestAccessValidation, validate, accessRequestController.requestAccess);
router.get('/access-requests', ...superAdminOnly, listAccessRequestsValidation, validate, accessRequestController.getAccessRequests);
router.post('/approve-access/:requestId', ...superAdminOnly, requestIdParam, validate, accessRequestController.approveAccess);
router.post('/reject-access/:requestId', ...superAdminOnly, rejectAccessValidation, validate, accessRequestController.rejectAccess);

export default router;
