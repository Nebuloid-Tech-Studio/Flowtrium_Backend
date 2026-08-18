import { query } from 'express-validator';
import { DeliverableApprovalState, TaskPriority, AttachmentType } from '../types';

const VALID_DELIVERY_TYPES = Object.values(AttachmentType);

export const listApprovalsValidation = [
  query('page')
    .optional()
    .isInt({ min: 1 }).withMessage('Page must be a positive integer')
    .toInt(),
  query('limit')
    .optional()
    .isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100')
    .toInt(),
  query('search')
    .optional()
    .trim(),
  query('status')
    .optional()
    .isIn(['ALL', ...Object.values(DeliverableApprovalState)])
    .withMessage(`Status must be one of: ALL, ${Object.values(DeliverableApprovalState).join(', ')}`),
  query('projectId')
    .optional()
    .isUUID().withMessage('Invalid project ID'),
  query('priority')
    .optional()
    .isIn(Object.values(TaskPriority)).withMessage(`Priority must be one of: ${Object.values(TaskPriority).join(', ')}`),
  query('deliveryType')
    .optional()
    .isIn(VALID_DELIVERY_TYPES).withMessage(`deliveryType must be one of: ${VALID_DELIVERY_TYPES.join(', ')}`),
];