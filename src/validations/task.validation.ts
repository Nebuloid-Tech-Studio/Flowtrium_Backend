import { body, param, query } from 'express-validator';
import { TaskPriority } from '../types';

function rejectUnknownFields(allowedFields: string[]) {
  return body().custom((_, { req }) => {
    const unknown = Object.keys(req.body || {}).filter((field) => !allowedFields.includes(field));
    if (unknown.length > 0) {
      throw new Error(`Unknown field${unknown.length > 1 ? 's' : ''} are not allowed: ${unknown.join(', ')}`);
    }
    return true;
  });
}

const CREATE_ALLOWED_FIELDS = [
  'title',
  'description',
  'priority',
  'deadline',
  'departmentId',
  'assigneeId',
  'statusId',
  'estimatedHours',
];

const UPDATE_ALLOWED_FIELDS = [
  'title',
  'description',
  'priority',
  'deadline',
  'departmentId',
  'assigneeId',
  'statusId',
  'progress',
  'estimatedHours',
  'actualHours',
];

export const projectIdParam = [
  param('projectId')
    .notEmpty().withMessage('Project ID is required')
    .isUUID().withMessage('Invalid project ID'),
];

export const taskIdParam = [
  param('taskId')
    .notEmpty().withMessage('Task ID is required')
    .isUUID().withMessage('Invalid task ID'),
];

export const listTasksValidation = [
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
  query('statusId')
    .optional()
    .isUUID().withMessage('Invalid status ID'),
  query('priority')
    .optional()
    .isIn(Object.values(TaskPriority)).withMessage(`Priority must be one of: ${Object.values(TaskPriority).join(', ')}`),
  query('departmentId')
    .optional()
    .isInt({ min: 1 }).withMessage('Department ID must be a positive integer')
    .toInt(),
  query('assigneeId')
    .optional()
    .isInt({ min: 1 }).withMessage('Assignee ID must be a positive integer')
    .toInt(),
];

export const globalListTasksValidation = [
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
  query('projectId')
    .optional()
    .isUUID().withMessage('Invalid project ID'),
  query('statusId')
    .optional()
    .isUUID().withMessage('Invalid status ID'),
  query('priority')
    .optional()
    .isIn(Object.values(TaskPriority)).withMessage(`Priority must be one of: ${Object.values(TaskPriority).join(', ')}`),
  query('departmentId')
    .optional()
    .isInt({ min: 1 }).withMessage('Department ID must be a positive integer')
    .toInt(),
  query('assigneeId')
    .optional()
    .isInt({ min: 1 }).withMessage('Assignee ID must be a positive integer')
    .toInt(),
  query('dueDate')
    .optional()
    .isISO8601().withMessage('Due date must be a valid date'),
  query('overdue')
    .optional()
    .isBoolean().withMessage('Overdue must be a boolean')
    .toBoolean(),
];

export const createTaskValidation = [
  body('title')
    .trim()
    .notEmpty().withMessage('Title is required')
    .isLength({ min: 1, max: 255 }).withMessage('Title must be 1-255 characters'),
  body('description')
    .optional()
    .trim()
    .isLength({ max: 5000 }).withMessage('Description must be at most 5000 characters'),
  body('priority')
    .optional()
    .isIn(Object.values(TaskPriority)).withMessage(`Priority must be one of: ${Object.values(TaskPriority).join(', ')}`),
  body('deadline')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Deadline must be a valid date'),
  body('departmentId')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Department ID must be a positive integer'),
  body('assigneeId')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Assignee ID must be a positive integer'),
  body('statusId')
    .optional()
    .isUUID().withMessage('Status ID must be a valid UUID'),
  body('estimatedHours')
    .optional({ values: 'null' })
    .isFloat({ min: 0 }).withMessage('Estimated hours must be a positive number'),

  rejectUnknownFields(CREATE_ALLOWED_FIELDS),
];

export const updateTaskValidation = [
  body('title')
    .optional()
    .trim()
    .notEmpty().withMessage('Title cannot be empty')
    .isLength({ min: 1, max: 255 }).withMessage('Title must be 1-255 characters'),
  body('description')
    .optional()
    .trim()
    .isLength({ max: 5000 }).withMessage('Description must be at most 5000 characters'),
  body('priority')
    .optional()
    .isIn(Object.values(TaskPriority)).withMessage(`Priority must be one of: ${Object.values(TaskPriority).join(', ')}`),
  body('deadline')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Deadline must be a valid date'),
  body('departmentId')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Department ID must be a positive integer'),
  body('assigneeId')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Assignee ID must be a positive integer'),
  body('statusId')
    .optional()
    .isUUID().withMessage('Status ID must be a valid UUID'),
  body('progress')
    .optional()
    .isInt({ min: 0, max: 100 }).withMessage('Progress must be between 0 and 100'),
  body('estimatedHours')
    .optional({ values: 'null' })
    .isFloat({ min: 0 }).withMessage('Estimated hours must be a positive number'),
  body('actualHours')
    .optional({ values: 'null' })
    .isFloat({ min: 0 }).withMessage('Actual hours must be a positive number'),

  rejectUnknownFields(UPDATE_ALLOWED_FIELDS),
];
