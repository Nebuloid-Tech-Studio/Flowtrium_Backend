import { body, param } from 'express-validator';

export const createInvitationValidation = [
  body('email').trim().notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Invalid email format')
    .isLength({ max: 255 }).withMessage('Email must be at most 255 characters'),
  body('role').isString().trim().isLength({ min: 1, max: 100 }).withMessage('Role is required'),
];

export const invitationIdParam = [
  param('id').isUUID().withMessage('Invalid invitation id'),
];

export const invitationTokenParam = [
  param('token').isHexadecimal().isLength({ min: 64, max: 64 }).withMessage('Invalid invitation link'),
];

export const acceptInvitationValidation = [
  body('token').isHexadecimal().isLength({ min: 64, max: 64 }).withMessage('Invalid invitation link'),
  body('firstName').trim().notEmpty().withMessage('First name is required')
    .isLength({ max: 100 }).withMessage('First name must be at most 100 characters'),
  body('lastName').trim().notEmpty().withMessage('Last name is required')
    .isLength({ max: 100 }).withMessage('Last name must be at most 100 characters'),
  body('phoneNumber').trim().notEmpty().withMessage('Phone number is required')
    .matches(/^\+?[\d\s\-()]{7,20}$/).withMessage('Invalid phone number'),
  body('password')
    .isLength({ min: 8, max: 128 }).withMessage('Password must be 8-128 characters')
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/).withMessage('Password must contain uppercase, lowercase, and a number'),
];
