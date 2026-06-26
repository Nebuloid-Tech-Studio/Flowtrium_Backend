import { body, param } from 'express-validator';
import { ProjectStatus, ProjectPriority } from '../types';

export const createProjectValidation = [
  body('name')
    .trim()
    .notEmpty().withMessage('Project name is required')
    .isLength({ min: 2, max: 255 }).withMessage('Project name must be 2-255 characters'),

  body('description')
    .optional()
    .trim()
    .isLength({ max: 2000 }).withMessage('Description must be at most 2000 characters'),

  body('status')
    .optional()
    .isIn(Object.values(ProjectStatus)).withMessage(`Status must be one of: ${Object.values(ProjectStatus).join(', ')}`),

  body('priority')
    .optional()
    .isIn(Object.values(ProjectPriority)).withMessage(`Priority must be one of: ${Object.values(ProjectPriority).join(', ')}`),

  body('managerId')
    .notEmpty().withMessage('Manager ID is required')
    .isInt({ min: 1 }).withMessage('Manager ID must be a positive integer'),

  body('startDate')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Start date must be a valid date'),

  body('deadline')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Deadline must be a valid date'),
];

export const updateProjectValidation = [
  body('name')
    .optional()
    .trim()
    .notEmpty().withMessage('Project name cannot be empty')
    .isLength({ min: 2, max: 255 }).withMessage('Project name must be 2-255 characters'),

  body('description')
    .optional()
    .trim()
    .isLength({ max: 2000 }).withMessage('Description must be at most 2000 characters'),

  body('status')
    .optional()
    .isIn(Object.values(ProjectStatus)).withMessage(`Status must be one of: ${Object.values(ProjectStatus).join(', ')}`),

  body('priority')
    .optional()
    .isIn(Object.values(ProjectPriority)).withMessage(`Priority must be one of: ${Object.values(ProjectPriority).join(', ')}`),

  body('managerId')
    .optional()
    .isInt({ min: 1 }).withMessage('Manager ID must be a positive integer'),

  body('startDate')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Start date must be a valid date'),

  body('deadline')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Deadline must be a valid date'),
];

export const projectIdParam = [
  param('id')
    .notEmpty().withMessage('Project ID is required')
    .isUUID().withMessage('Invalid project ID'),
];
