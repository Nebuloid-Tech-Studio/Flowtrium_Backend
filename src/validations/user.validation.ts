import { body, param, query } from 'express-validator';
import { UserStatus } from '../types';

export const updateUserValidation = [
  body('skills')
    .optional()
    .isArray().withMessage('Skills must be a list of skill names'),

  body('skills.*')
    .isString().withMessage('Each skill must be text')
    .bail()
    .trim()
    .notEmpty().withMessage('Skill names cannot be empty'),

  body('name')
    .optional()
    .trim()
    .notEmpty().withMessage('Name cannot be empty')
    .isLength({ min: 2, max: 100 }).withMessage('Name must be 2-100 characters'),

  body('phoneNumber')
    .optional()
    .trim()
    .notEmpty().withMessage('Phone number cannot be empty')
    .matches(/^\+?[\d\s\-()]{7,20}$/).withMessage('Invalid phone number'),

  body('email')
    .optional()
    .trim()
    .notEmpty().withMessage('Email cannot be empty')
    .isEmail().withMessage('Invalid email format')
    // Lowercase only, the same policy as signup and invitations. Never normalizeEmail(): for Gmail it removes dots
    // and "+tag", and for other providers it removes parts of the address, which silently changes who the person is.
    .toLowerCase(),

  body('password')
    .optional()
    .isLength({ min: 8, max: 128 }).withMessage('Password must be 8-128 characters')
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/).withMessage('Password must contain uppercase, lowercase, and a number'),

  body('roleId')
    .optional()
    .isInt().withMessage('Role ID must be an integer')
    .toInt(),

  body('departmentId')
    .optional({ nullable: true })
    .isInt().withMessage('Department ID must be an integer')
    .toInt(),

  body('designation')
    .optional()
    .trim()
    .isLength({ max: 100 }).withMessage('Designation must be at most 100 characters'),

  body('employeeCode')
    .optional()
    .trim()
    .isLength({ max: 50 }).withMessage('Employee code must be at most 50 characters'),

  body('status')
    .optional()
    .isIn(Object.values(UserStatus)).withMessage(`Status must be one of: ${Object.values(UserStatus).join(', ')}`),
];

export const userIdParam = [
  param('id')
    .notEmpty().withMessage('User ID is required')
    .isInt().withMessage('User ID must be an integer')
    .toInt(),
];

export const listUsersValidation = [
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

  query('roleId')
    .optional()
    .isInt().withMessage('Role ID must be an integer')
    .toInt(),

  query('departmentId')
    .optional()
    .isInt().withMessage('Department ID must be an integer')
    .toInt(),

  query('status')
    .optional()
    .isIn(Object.values(UserStatus)).withMessage(`Status must be one of: ${Object.values(UserStatus).join(', ')}`),
];
