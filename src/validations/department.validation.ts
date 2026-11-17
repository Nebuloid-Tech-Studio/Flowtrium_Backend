import { body, param } from 'express-validator';
import { DepartmentStatus } from '../types';

export const createDepartmentValidation = [
  body('name')
    .trim()
    .notEmpty().withMessage('Department name is required')
    .isLength({ min: 2, max: 100 }).withMessage('Department name must be 2-100 characters'),

  body('code')
    .optional()
    .trim()
    .isLength({ min: 1, max: 50 }).withMessage('Department code must be at most 50 characters')
    .toUpperCase(),

  body('description')
    .optional()
    .trim()
    .isLength({ max: 500 }).withMessage('Description must be at most 500 characters'),

  body('headOfDepartmentId')
    .optional({ nullable: true })
    .isInt().withMessage('Head of department ID must be an integer')
    .toInt(),

  body('parentDepartmentId')
    .optional({ nullable: true })
    .isInt().withMessage('Parent department ID must be an integer')
    .toInt(),

  body('designations')
    .optional()
    .isArray({ max: 50 }).withMessage('Designations must be a list of at most 50 titles'),
  body('designations.*')
    .isString().withMessage('Each designation must be text')
    .trim()
    .isLength({ max: 100 }).withMessage('A designation must be at most 100 characters'),
  body('status')
    .optional()
    .isIn(Object.values(DepartmentStatus)).withMessage(`Status must be one of: ${Object.values(DepartmentStatus).join(', ')}`),
];

export const updateDepartmentValidation = [
  body('name')
    .optional()
    .trim()
    .notEmpty().withMessage('Department name cannot be empty')
    .isLength({ min: 2, max: 100 }).withMessage('Department name must be 2-100 characters'),

  body('code')
    .optional()
    .trim()
    .notEmpty().withMessage('Department code cannot be empty')
    .isLength({ min: 1, max: 50 }).withMessage('Department code must be at most 50 characters')
    .toUpperCase(),

  body('description')
    .optional({ nullable: true })
    .trim()
    .isLength({ max: 500 }).withMessage('Description must be at most 500 characters'),

  body('headOfDepartmentId')
    .optional({ nullable: true })
    .isInt().withMessage('Head of department ID must be an integer')
    .toInt(),

  body('parentDepartmentId')
    .optional({ nullable: true })
    .isInt().withMessage('Parent department ID must be an integer')
    .toInt(),

  body('designations')
    .optional()
    .isArray({ max: 50 }).withMessage('Designations must be a list of at most 50 titles'),
  body('designations.*')
    .isString().withMessage('Each designation must be text')
    .trim()
    .isLength({ max: 100 }).withMessage('A designation must be at most 100 characters'),
  body('status')
    .optional()
    .isIn(Object.values(DepartmentStatus)).withMessage(`Status must be one of: ${Object.values(DepartmentStatus).join(', ')}`),
];

export const addDepartmentMembersValidation = [
  body('userIds')
    .isArray({ min: 1 }).withMessage('User IDs must be a non-empty array'),
  body('userIds.*')
    .isInt().withMessage('Each user ID must be an integer'),
];

export const departmentIdParam = [
  param('id')
    .notEmpty().withMessage('Department ID is required')
    .isInt().withMessage('Department ID must be an integer')
    .toInt(),
];

export const userIdParam = [
  param('userId')
    .notEmpty().withMessage('User ID is required')
    .isInt().withMessage('User ID must be an integer')
    .toInt(),
];
