import { body, param } from 'express-validator';
import { ProjectPriority, ProjectVisibility, ProjectApprovalState } from '../types';
import { ProjectMemberRole } from '../services/task-authorization.service';

const ALLOWED_SORT = ['createdAt', 'updatedAt', 'priority', 'startDate', 'endDate', 'projectCode'];

export const createProjectValidation = [
  body('name')
    .trim()
    .notEmpty().withMessage('Project name is required')
    .isLength({ min: 2, max: 255 }).withMessage('Project name must be 2-255 characters'),

  body('description')
    .optional()
    .trim()
    .isLength({ max: 2000 }).withMessage('Description must be at most 2000 characters'),

  body('priority')
    .optional()
    .isIn(Object.values(ProjectPriority)).withMessage(`Priority must be one of: ${Object.values(ProjectPriority).join(', ')}`),

  body('managerId')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Manager ID must be a positive integer'),

  body('startDate')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Start date must be a valid date'),

  body('deadline')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Deadline must be a valid date'),

  body('projectType')
    .optional()
    .trim()
    .isLength({ max: 100 }).withMessage('Project type must be at most 100 characters'),

  body('departmentId')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Department ID must be a positive integer'),

  body('templateId')
    .optional({ values: 'null' })
    .isUUID().withMessage('Template ID must be a valid UUID'),

  body('visibility')
    .optional()
    .isIn(Object.values(ProjectVisibility)).withMessage(`Visibility must be one of: ${Object.values(ProjectVisibility).join(', ')}`),

  body('estimatedDuration')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Estimated duration must be a positive integer'),

  body('endDate')
    .optional({ values: 'null' })
    .isISO8601().withMessage('End date must be a valid date'),
];

export const updateProjectValidation = [
  body('status')
    .optional()
    .isIn(['DRAFT', 'ACTIVE', 'ON_HOLD', 'DELAYED', 'COMPLETED', 'ARCHIVED'])
    .withMessage('Status must be one of: Draft, Active, On hold, Delayed, Completed, Archived'),

  body('name')
    .optional()
    .trim()
    .notEmpty().withMessage('Project name cannot be empty')
    .isLength({ min: 2, max: 255 }).withMessage('Project name must be 2-255 characters'),

  body('description')
    .optional()
    .trim()
    .isLength({ max: 2000 }).withMessage('Description must be at most 2000 characters'),

  body('priority')
    .optional()
    .isIn(Object.values(ProjectPriority)).withMessage(`Priority must be one of: ${Object.values(ProjectPriority).join(', ')}`),

  body('managerId')
    .optional()
    .isInt({ min: 1 }).withMessage('Manager ID must be a positive integer'),

  body('startDate')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Start date must be a valid date'),

  body('endDate')
    .optional({ values: 'null' })
    .isISO8601().withMessage('End date must be a valid date'),

  body('deadline')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Deadline must be a valid date'),

  body('projectType')
    .optional()
    .trim()
    .isLength({ max: 100 }).withMessage('Project type must be at most 100 characters'),

  body('departmentId')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Department ID must be a positive integer'),

  body('templateId')
    .optional({ values: 'null' })
    .isUUID().withMessage('Template ID must be a valid UUID'),

  body('visibility')
    .optional()
    .isIn(Object.values(ProjectVisibility)).withMessage(`Visibility must be one of: ${Object.values(ProjectVisibility).join(', ')}`),

  body('estimatedDuration')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Estimated duration must be a positive integer'),

  body('actualCompletionDate')
    .optional({ values: 'null' })
    .isISO8601().withMessage('Actual completion date must be a valid date'),

  body('progress')
    .optional()
    .isInt({ min: 0, max: 100 }).withMessage('Progress must be between 0 and 100'),

  body('approvalState')
    .optional()
    .isIn(Object.values(ProjectApprovalState)).withMessage(`Approval state must be one of: ${Object.values(ProjectApprovalState).join(', ')}`),

  body('statusId')
    .optional()
    .isUUID().withMessage('Status ID must be a valid UUID'),

  body('organizationId').not().exists().withMessage('Organization ID cannot be changed'),
  body('projectCode').not().exists().withMessage('Project code cannot be changed'),
  body('createdBy').not().exists().withMessage('Creator cannot be changed'),
  body('ownerId').not().exists().withMessage('Owner cannot be changed'),
];

export const projectIdParam = [
  param('id')
    .notEmpty().withMessage('Project ID is required')
    .isUUID().withMessage('Invalid project ID'),
];

export const addProjectMemberValidation = [
  body('userId')
    .notEmpty().withMessage('User ID is required')
    .isInt({ min: 1 }).withMessage('User ID must be a positive integer')
    .toInt(),
  body('roleInProject')
    .optional({ values: 'null' })
    .isIn(Object.values(ProjectMemberRole))
    .withMessage(`Role must be one of: ${Object.values(ProjectMemberRole).join(', ')}`),
];

export const projectMemberUserIdParam = [
  param('userId')
    .notEmpty().withMessage('User ID is required')
    .isInt({ min: 1 }).withMessage('User ID must be a positive integer')
    .toInt(),
];


