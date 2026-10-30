import { body, param } from 'express-validator';

export const createMilestoneValidation = [
  body('title')
    .trim()
    .notEmpty().withMessage('Title is required')
    .isLength({ max: 255 }).withMessage('Title must be at most 255 characters'),
  body('description')
    .optional({ values: 'null' })
    .trim()
    .isLength({ max: 2000 }).withMessage('Description must be at most 2000 characters'),
  body('dueDate')
    .notEmpty().withMessage('Due date is required')
    .isISO8601().withMessage('Due date must be a valid date'),
];

export const updateMilestoneValidation = [
  body('title')
    .optional()
    .trim()
    .notEmpty().withMessage('Title cannot be empty')
    .isLength({ max: 255 }).withMessage('Title must be at most 255 characters'),
  body('description')
    .optional({ values: 'null' })
    .trim()
    .isLength({ max: 2000 }).withMessage('Description must be at most 2000 characters'),
  body('dueDate')
    .optional()
    .isISO8601().withMessage('Due date must be a valid date'),
  body('completed')
    .optional()
    .isBoolean().withMessage('Completed must be true or false')
    .toBoolean(),
];

export const milestoneIdParam = [
  param('milestoneId').isUUID().withMessage('Invalid milestone id'),
];
