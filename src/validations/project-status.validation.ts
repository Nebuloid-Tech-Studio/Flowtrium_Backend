import { body, param, query } from 'express-validator';

const hexColorRegex = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/;

export const updateStatusValidation = [
  body('name')
    .optional()
    .trim()
    .notEmpty().withMessage('Status name cannot be empty')
    .isLength({ min: 2, max: 100 }).withMessage('Status name must be 2-100 characters'),

  body('description')
    .optional({ nullable: true })
    .trim()
    .isLength({ max: 500 }).withMessage('Description must be at most 500 characters'),

  body('color')
    .optional()
    .trim()
    .matches(hexColorRegex).withMessage('Color must be a valid hex color (e.g. #3B82F6)'),

  body('sortOrder')
    .optional()
    .isInt({ min: 1 }).withMessage('Sort order must be a positive integer')
    .toInt(),

  body('isDefault')
    .optional()
    .isBoolean().withMessage('isDefault must be a boolean')
    .toBoolean(),

  body('isCompleted')
    .optional()
    .isBoolean().withMessage('isCompleted must be a boolean')
    .toBoolean(),
];

export const statusIdParam = [
  param('id')
    .notEmpty().withMessage('Status ID is required')
    .isUUID().withMessage('Status ID must be a valid UUID'),
];

export const listStatusesValidation = [
  query('search')
    .optional()
    .trim(),

  query('includeArchived')
    .optional()
    .isIn(['true', 'false']).withMessage('includeArchived must be true or false'),
];

export const reorderStatusesValidation = [
  body('statuses')
    .isArray({ min: 1 }).withMessage('statuses must be a non-empty array'),

  body('statuses.*.id')
    .notEmpty().withMessage('Status ID is required')
    .isUUID().withMessage('Status ID must be a valid UUID'),

  body('statuses.*.sortOrder')
    .notEmpty().withMessage('Sort order is required')
    .isInt({ min: 1 }).withMessage('Sort order must be a positive integer')
    .toInt(),
];
