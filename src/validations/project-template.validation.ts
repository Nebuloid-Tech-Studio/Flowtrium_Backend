import { body, param, query } from 'express-validator';
import { TemplateCategory, TemplateDefaultStatus, TemplateTaskPriority } from '../types';

export const createTemplateValidation = [
  body('name')
    .trim()
    .notEmpty().withMessage('Template name is required')
    .isLength({ min: 2, max: 100 }).withMessage('Template name must be 2-100 characters'),

  body('description')
    .optional()
    .trim()
    .isLength({ max: 1000 }).withMessage('Description must be at most 1000 characters'),

  body('category')
    .notEmpty().withMessage('Category is required')
    .isIn(Object.values(TemplateCategory)).withMessage(`Category must be one of: ${Object.values(TemplateCategory).join(', ')}`),

  body('defaultStatus')
    .notEmpty().withMessage('Default status is required')
    .isIn(Object.values(TemplateDefaultStatus)).withMessage(`Default status must be one of: ${Object.values(TemplateDefaultStatus).join(', ')}`),

  body('defaultDepartmentId')
    .optional({ nullable: true })
    .isInt().withMessage('Department ID must be an integer')
    .toInt(),

  body('tasks')
    .optional()
    .isArray().withMessage('Tasks must be an array'),

  body('tasks.*.taskName')
    .if(body('tasks').isArray())
    .trim()
    .notEmpty().withMessage('Task name is required'),

  body('tasks.*.description')
    .optional()
    .trim(),

  body('tasks.*.priority')
    .if(body('tasks').isArray())
    .notEmpty().withMessage('Task priority is required')
    .isIn(Object.values(TemplateTaskPriority)).withMessage(`Priority must be one of: ${Object.values(TemplateTaskPriority).join(', ')}`),

  body('tasks.*.defaultRoleId')
    .optional({ nullable: true })
    .isInt().withMessage('Role ID must be an integer')
    .toInt(),

  body('tasks.*.sortOrder')
    .optional()
    .isInt({ min: 0 }).withMessage('Sort order must be a non-negative integer')
    .toInt(),
];

export const updateTemplateValidation = [
  body('name')
    .optional()
    .trim()
    .notEmpty().withMessage('Template name cannot be empty')
    .isLength({ min: 2, max: 100 }).withMessage('Template name must be 2-100 characters'),

  body('description')
    .optional({ nullable: true })
    .trim()
    .isLength({ max: 1000 }).withMessage('Description must be at most 1000 characters'),

  body('category')
    .optional()
    .isIn(Object.values(TemplateCategory)).withMessage(`Category must be one of: ${Object.values(TemplateCategory).join(', ')}`),

  body('defaultStatus')
    .optional()
    .isIn(Object.values(TemplateDefaultStatus)).withMessage(`Default status must be one of: ${Object.values(TemplateDefaultStatus).join(', ')}`),

  body('defaultDepartmentId')
    .optional({ nullable: true })
    .isInt().withMessage('Department ID must be an integer')
    .toInt(),

  body('tasks')
    .optional()
    .isArray().withMessage('Tasks must be an array'),

  body('tasks.*.taskName')
    .if(body('tasks').isArray())
    .trim()
    .notEmpty().withMessage('Task name is required'),

  body('tasks.*.description')
    .optional()
    .trim(),

  body('tasks.*.priority')
    .if(body('tasks').isArray())
    .notEmpty().withMessage('Task priority is required')
    .isIn(Object.values(TemplateTaskPriority)).withMessage(`Priority must be one of: ${Object.values(TemplateTaskPriority).join(', ')}`),

  body('tasks.*.defaultRoleId')
    .optional({ nullable: true })
    .isInt().withMessage('Role ID must be an integer')
    .toInt(),

  body('tasks.*.sortOrder')
    .optional()
    .isInt({ min: 0 }).withMessage('Sort order must be a non-negative integer')
    .toInt(),
];

export const templateIdParam = [
  param('id')
    .notEmpty().withMessage('Template ID is required')
    .isUUID().withMessage('Template ID must be a valid UUID'),
];

export const listTemplatesValidation = [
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

  query('category')
    .optional()
    .isIn(Object.values(TemplateCategory)).withMessage(`Category must be one of: ${Object.values(TemplateCategory).join(', ')}`),

  query('status')
    .optional()
    .isIn(Object.values(TemplateDefaultStatus)).withMessage(`Status must be one of: ${Object.values(TemplateDefaultStatus).join(', ')}`),
];
