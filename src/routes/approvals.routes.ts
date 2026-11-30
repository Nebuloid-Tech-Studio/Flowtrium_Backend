import { Router } from 'express';
import { requirePermission } from '../middlewares/permission.middleware';
import * as approvalsController from '../controllers/approvals.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validation.middleware';
import { listApprovalsValidation } from '../validations/approvals.validation';

const router = Router();

router.use(authenticate);
router.use(requirePermission('VIEW_APPROVALS'));
// The list and its counts name tasks and their designs, so they need what opening a task needs.
router.use(requirePermission('VIEW_TASKS'));

router.get('/', listApprovalsValidation, validate, approvalsController.list);
router.get('/obligations', approvalsController.obligations);
router.get('/task-reviews', approvalsController.taskReviews);

export default router;