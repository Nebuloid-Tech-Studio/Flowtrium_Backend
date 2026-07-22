import { body } from 'express-validator';
import { User } from '../models/user.model';
import { Department } from '../models/department.model';

const PRIORITY_VALUES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
const VISIBILITY_VALUES = ['PRIVATE', 'TEAM', 'ORGANIZATION'];

const ALLOWED_FIELDS = [
  'defaultPriority',
  'defaultProjectManagerId',
  'defaultDepartmentId',
  'defaultVisibility',
  'allowMemberInvite',
  'allowFileSharing',
  'autoAssignProjectManager',
  'inheritApprovalWorkflow',
  'inheritWorkingSchedule',
  'inheritProjectStatuses',
];

export const updateProjectDefaultsValidation = [
  body()
    .custom((_value, { req }) => {
      const unknownFields = Object.keys(req.body).filter(
        (key) => !ALLOWED_FIELDS.includes(key),
      );
      if (unknownFields.length > 0) {
        throw new Error(`Unknown fields: ${unknownFields.join(', ')}`);
      }
      return true;
    }),

  body('defaultPriority')
    .optional()
    .isIn(PRIORITY_VALUES).withMessage(`defaultPriority must be one of: ${PRIORITY_VALUES.join(', ')}`),

  body('defaultProjectManagerId')
    .optional({ nullable: true })
    .isInt({ min: 1 }).withMessage('defaultProjectManagerId must be a positive integer')
    .custom(async (value, { req }) => {
      const user = await User.findByPk(value, {
        attributes: ['id', 'organizationId', 'status'],
      });
      if (!user) {
        throw new Error('Default manager not found');
      }
      if (user.organizationId !== req.user!.orgId) {
        throw new Error('Cross organization access');
      }
      if (user.status !== 'ACTIVE') {
        throw new Error('Default manager must be an active user');
      }
      return true;
    }),

  body('defaultDepartmentId')
    .optional({ nullable: true })
    .isInt({ min: 1 }).withMessage('defaultDepartmentId must be a positive integer')
    .custom(async (value, { req }) => {
      const department = await Department.findByPk(value, {
        attributes: ['id', 'organizationId'],
      });
      if (!department) {
        throw new Error('Department not found');
      }
      if (department.organizationId !== req.user!.orgId) {
        throw new Error('Cross organization access');
      }
      return true;
    }),

  body('defaultVisibility')
    .optional()
    .isIn(VISIBILITY_VALUES).withMessage(`defaultVisibility must be one of: ${VISIBILITY_VALUES.join(', ')}`),

  body('allowMemberInvite')
    .optional()
    .isBoolean().withMessage('allowMemberInvite must be a boolean')
    .toBoolean(),

  body('allowFileSharing')
    .optional()
    .isBoolean().withMessage('allowFileSharing must be a boolean')
    .toBoolean(),

  body('autoAssignProjectManager')
    .optional()
    .isBoolean().withMessage('autoAssignProjectManager must be a boolean')
    .toBoolean(),

  body('inheritApprovalWorkflow')
    .optional()
    .isBoolean().withMessage('inheritApprovalWorkflow must be a boolean')
    .toBoolean(),

  body('inheritWorkingSchedule')
    .optional()
    .isBoolean().withMessage('inheritWorkingSchedule must be a boolean')
    .toBoolean(),

  body('inheritProjectStatuses')
    .optional()
    .isBoolean().withMessage('inheritProjectStatuses must be a boolean')
    .toBoolean(),
];
