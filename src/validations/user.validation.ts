import { body, param, query } from 'express-validator';
import { UserStatus } from '../types';

export const createUserValidation = [
  body('firstName')
    .trim()
    .notEmpty().withMessage('First name is required')
    .isLength({ min: 1, max: 100 }).withMessage('First name must be 1-100 characters'),

  body('lastName')
    .trim()
    .notEmpty().withMessage('Last name is required')
    .isLength({ min: 1, max: 100 }).withMessage('Last name must be 1-100 characters'),

  body('phoneNumber')
    .trim()
    .notEmpty().withMessage('Phone number is required')
    .matches(/^\+?[\d\s\-()]{7,20}$/).withMessage('Invalid phone number'),

  body('email')
    .trim()
    .notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Invalid email format')
    .normalizeEmail(),

  body('roleId')
    .notEmpty().withMessage('Role is required')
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

  body('skills')
    .optional()
    .isArray().withMessage('Skills must be an array'),

  body('skills.*')
    .optional()
    .isString().withMessage('Each skill must be a string')
    .trim()
    .notEmpty().withMessage('Skill cannot be empty'),
];

export const updateUserValidation = [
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
    .normalizeEmail(),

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
