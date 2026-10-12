import { body, param, query } from 'express-validator';

export const requestAccessValidation = [
  body('firstName').trim().notEmpty().withMessage('First name is required')
    .isLength({ max: 100 }).withMessage('First name must be at most 100 characters'),
  body('lastName').trim().notEmpty().withMessage('Last name is required')
    .isLength({ max: 100 }).withMessage('Last name must be at most 100 characters'),
  body('phoneNumber').trim().notEmpty().withMessage('Phone number is required')
    .matches(/^\+?[\d\s\-()]{7,20}$/).withMessage('Invalid phone number'),
  body('email').trim().notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Invalid email format')
    .isLength({ max: 255 }).withMessage('Email must be at most 255 characters')
    .toLowerCase(),
  // Only new organizations apply here; Managers and Employees join by invitation.
  body('requestedRole').equals('Owner')
    .withMessage('Access requests are for new organizations. Ask your organization to invite you.'),
  body('companyName').optional({ values: 'falsy' }).trim()
    .isLength({ max: 255 }).withMessage('Company name must be at most 255 characters'),
  body('companyName').if(body('requestedRole').equals('Owner'))
    .trim().notEmpty().withMessage('Company name is required for Owner role'),
];

export const requestIdParam = [
  param('requestId').isInt({ min: 1 }).withMessage('Invalid request id').toInt(),
];

export const listAccessRequestsValidation = [
  query('status').optional().isIn(['PENDING', 'APPROVED', 'REJECTED']).withMessage('Invalid status'),
];

export const rejectAccessValidation = [
  ...requestIdParam,
  body('rejectionReason').trim().notEmpty().withMessage('Rejection reason is required')
    .isLength({ max: 1000 }).withMessage('Rejection reason must be at most 1000 characters'),
];
