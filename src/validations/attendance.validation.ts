import { body, param, query } from 'express-validator';

// Employee and organization IDs always come from the authenticated identity.
export const checkInValidation = [
  body('checkInRequestId').isUUID(4).withMessage('A UUID v4 check-in request ID is required'),
  body('workMode').optional().isIn(['WFO', 'WFH', 'ON_SITE']),
  body('notes').optional().isString().bail().trim().isLength({ max: 2000 }),
];
export const sessionValidation = [body('sessionId').isUUID().withMessage('Session ID is required')];
export const breakStartValidation = [...sessionValidation, body('reason').optional().isString().bail().trim().isLength({ max: 200 })];
export const breakEndValidation = [...sessionValidation, body('breakId').isUUID().withMessage('Break ID is required')];
export const listAttendanceValidation = [
  query('from').optional().isString(), query('to').optional().isString(),
  query('employeeId').optional().isInt({ min: 1 }).toInt(),
  query('page').optional().isInt({ min: 1, max: 100000 }).toInt(),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
];
export const agentIdValidation = [param('id').isUUID()];
export const createAgentValidation = [
  body('name').isString().bail().trim().isLength({ min: 1, max: 100 }),
  body('deviceType').isIn(['DESKTOP', 'MOBILE', 'KIOSK']),
];
export const updateAgentValidation = [
  ...agentIdValidation,
  body('name').optional().isString().bail().trim().isLength({ min: 1, max: 100 }),
  body('isActive').optional().isBoolean({ strict: true }),
  body().custom((value) => value && (value.name !== undefined || value.isActive !== undefined)).withMessage('Provide a name or active status'),
];

export const entryRequestValidation = [
  body('startedAt').isISO8601().withMessage('A start date and time with timezone is required'),
  body('endedAt').isISO8601().withMessage('An end date and time with timezone is required'),
  body('workMode').optional().isIn(['WFO', 'WFH', 'ON_SITE']),
  body('reason').isString().bail().trim().isLength({ min: 3, max: 500 }).withMessage('A reason of 3 to 500 characters is required'),
];
export const entryDecisionValidation = [
  param('id').isUUID().withMessage('Request ID is required'),
  body('decision').isIn(['APPROVE', 'REJECT']).withMessage('Decision must be APPROVE or REJECT'),
  body('note').optional({ values: 'null' }).isString().bail().trim().isLength({ max: 500 }),
];
