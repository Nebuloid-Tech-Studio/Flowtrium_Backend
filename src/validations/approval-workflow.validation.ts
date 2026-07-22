import { body } from 'express-validator';

const ALLOWED_FIELDS = [
  'approvalRequiredBeforeCompletion',
  'multiLevelApproval',
  'managerApprovalRequired',
  'ownerApprovalRequired',
  'autoNotifyManager',
  'autoNotifyAdmin',
];

export const updateWorkflowValidation = [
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

  body('approvalRequiredBeforeCompletion')
    .optional()
    .isBoolean().withMessage('approvalRequiredBeforeCompletion must be a boolean')
    .toBoolean(),

  body('multiLevelApproval')
    .optional()
    .isBoolean().withMessage('multiLevelApproval must be a boolean')
    .toBoolean(),

  body('managerApprovalRequired')
    .optional()
    .isBoolean().withMessage('managerApprovalRequired must be a boolean')
    .toBoolean(),

  body('ownerApprovalRequired')
    .optional()
    .isBoolean().withMessage('ownerApprovalRequired must be a boolean')
    .toBoolean(),

  body('autoNotifyManager')
    .optional()
    .isBoolean().withMessage('autoNotifyManager must be a boolean')
    .toBoolean(),

  body('autoNotifyAdmin')
    .optional()
    .isBoolean().withMessage('autoNotifyAdmin must be a boolean')
    .toBoolean(),
];
