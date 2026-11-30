import { query } from 'express-validator';
import { DeliverableApprovalState, TaskPriority, AttachmentType } from '../types';
import { APPROVAL_CARDS, APPROVAL_SORTS, APPROVAL_VIEWS } from '../services/approval-list-rules';

/** A real calendar date written YYYY-MM-DD. */
const calendarDate = (name: string) =>
  query(name)
    .optional()
    .matches(/^\d{4}-\d{2}-\d{2}$/)
    .isISO8601({ strict: true })
    .withMessage(`${name} must be a date (YYYY-MM-DD)`);

const oneOf = (name: string, values: readonly string[]) =>
  query(name).optional().isIn([...values]).withMessage(`${name} must be one of: ${values.join(', ')}`);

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
    .isString().withMessage('Search must be text')
    .trim()
    .isLength({ max: 200 }).withMessage('Search must be at most 200 characters'),
  oneOf('view', APPROVAL_VIEWS),
  oneOf('card', APPROVAL_CARDS),
  oneOf('sort', APPROVAL_SORTS),
  calendarDate('submittedFrom'),
  calendarDate('submittedTo'),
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