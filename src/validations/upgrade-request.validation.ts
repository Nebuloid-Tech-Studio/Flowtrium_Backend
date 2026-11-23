import { body, param, query } from 'express-validator';

// UNTESTED and INACTIVE (Step 7). Attached only by src/routes/upgrade-request.routes.ts, which nothing mounts yet.

export const tenantRequestValidation = [
  body('message').optional({ values: 'falsy' }).trim()
    .isLength({ max: 1000 }).withMessage('The message must be at most 1000 characters'),
];

export const requestIdParam = [
  param('id').isUUID().withMessage('Invalid request id'),
];

export const listUpgradeRequestsValidation = [
  query('status').optional().isIn(['PENDING', 'APPROVED', 'REJECTED']).withMessage('Invalid status'),
  query('organizationId').optional().isUUID().withMessage('Invalid organization id'),
];

export const approveUpgradeRequestValidation = [
  ...requestIdParam,
  body('note').optional({ values: 'falsy' }).trim()
    .isLength({ max: 1000 }).withMessage('The note must be at most 1000 characters'),
];

export const rejectUpgradeRequestValidation = [
  ...requestIdParam,
  body('note').trim().notEmpty().withMessage('A rejection note is required')
    .isLength({ max: 1000 }).withMessage('The note must be at most 1000 characters'),
];
