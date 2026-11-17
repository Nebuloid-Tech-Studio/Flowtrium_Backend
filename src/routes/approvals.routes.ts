import { Router } from 'express';
import { requirePermission } from '../middlewares/permission.middleware';
import * as approvalsController from '../controllers/approvals.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validation.middleware';
import { listApprovalsValidation } from '../validations/approvals.validation';

const router = Router();

router.use(authenticate);
router.use(requirePermission('VIEW_APPROVALS'));

router.get('/', listApprovalsValidation, validate, approvalsController.list);

export default router;