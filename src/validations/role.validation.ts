import { body, param } from 'express-validator';
import { AccessLevel } from '../types';

export const createRoleValidation = [
  body('name')
    .trim()
    .notEmpty().withMessage('Role name is required')
    .isLength({ min: 2, max: 100 }).withMessage('Role name must be 2-100 characters'),

  body('description')
    .optional()
    .trim()
    .isLength({ max: 500 }).withMessage('Description must be at most 500 characters'),
];

export const roleIdParam = [
  param('id')
    .notEmpty().withMessage('Role ID is required')
    .isInt().withMessage('Role ID must be an integer')
    .toInt(),
];

export const updateRolePermissionsValidation = [
  body('permissions')
    .isArray({ min: 1 }).withMessage('Permissions array is required')
    .bail()
    .custom((items) => new Set(items.map((item: { permissionId?: unknown }) => String(item?.permissionId))).size === items.length)
    .withMessage('Each permission may appear only once'),

  body('permissions.*.permissionId')
    .isInt().withMessage('Permission ID must be an integer')
    .toInt(),

  body('permissions.*.accessLevel')
    .isIn(Object.values(AccessLevel)).withMessage(`Access level must be one of: ${Object.values(AccessLevel).join(', ')}`),
];
