import { Router } from 'express';
import * as approvalsController from '../controllers/approvals.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validation.middleware';
import { listApprovalsValidation } from '../validations/approvals.validation';

const router = Router();

router.use(authenticate);

router.get('/', listApprovalsValidation, validate, approvalsController.list);

export default router;