import { body, param, query } from 'express-validator';
import { AttachmentType, TaskPriority } from '../types';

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

export const commentIdParam = [
  param('commentId')
    .notEmpty().withMessage('Comment ID is required')
    .isUUID().withMessage('Invalid comment ID'),
];

export const attachmentIdParam = [
  param('attachmentId')
    .notEmpty().withMessage('Attachment ID is required')
    .isUUID().withMessage('Invalid attachment ID'),
];

export const createLinkValidation = [
  body('title')
    .trim()
    .notEmpty().withMessage('Title is required')
    .isLength({ min: 1, max: 255 }).withMessage('Title must be 1-255 characters'),
  body('url')
    .trim()
    .notEmpty().withMessage('URL is required')
    .isURL({
      protocols: ['http', 'https'],
      require_protocol: true,
    }).withMessage('URL must be a valid http(s) link'),
];

export const subtaskIdParam = [
  param('subtaskId')
    .notEmpty().withMessage('Subtask ID is required')
    .isUUID().withMessage('Invalid subtask ID'),
];

export const deliverableIdParam = [
  param('deliverableId')
    .notEmpty().withMessage('Deliverable ID is required')
    .isUUID().withMessage('Invalid deliverable ID'),
];

export const versionIdParam = [
  param('versionId')
    .notEmpty().withMessage('Version ID is required')
    .isUUID().withMessage('Invalid version ID'),
];

export const annotationIdParam = [
  param('annotationId')
    .notEmpty().withMessage('Annotation ID is required')
    .isUUID().withMessage('Invalid annotation ID'),
];

const CREATE_ANNOTATION_ALLOWED_FIELDS = ['x', 'y', 'comment'];

export const createAnnotationValidation = [
  body('x')
    .notEmpty().withMessage('x is required')
    .isFloat({ min: 0, max: 1 }).withMessage('x must be between 0 and 1'),
  body('y')
    .notEmpty().withMessage('y is required')
    .isFloat({ min: 0, max: 1 }).withMessage('y must be between 0 and 1'),
  body('comment')
    .trim()
    .notEmpty().withMessage('Comment is required')
    .isLength({ max: 2000 }).withMessage('Comment must be at most 2000 characters'),

  rejectUnknownFields(CREATE_ANNOTATION_ALLOWED_FIELDS),
];

const DELIVERABLE_ALLOWED_FIELDS = ['name', 'description', 'requiresApproval', 'sortOrder'];

export const createDeliverableValidation = [
  body('name')
    .trim()
    .notEmpty().withMessage('Name is required')
    .isLength({ min: 1, max: 255 }).withMessage('Name must be 1-255 characters'),
  body('description')
    .optional({ values: 'null' })
    .trim()
    .isLength({ max: 5000 }).withMessage('Description must be at most 5000 characters'),
  body('requiresApproval')
    .optional()
    .isBoolean().withMessage('Requires approval must be a boolean'),
  body('sortOrder')
    .optional({ values: 'null' })
    .isInt().withMessage('Sort order must be an integer'),

  rejectUnknownFields(DELIVERABLE_ALLOWED_FIELDS),
];

export const updateDeliverableValidation = [
  body('name')
    .optional()
    .trim()
    .notEmpty().withMessage('Name cannot be empty')
    .isLength({ min: 1, max: 255 }).withMessage('Name must be 1-255 characters'),
  body('description')
    .optional({ values: 'null' })
    .trim()
    .isLength({ max: 5000 }).withMessage('Description must be at most 5000 characters'),
  body('requiresApproval')
    .optional()
    .isBoolean().withMessage('Requires approval must be a boolean'),
  body('sortOrder')
    .optional({ values: 'null' })
    .isInt().withMessage('Sort order must be an integer'),

  rejectUnknownFields(DELIVERABLE_ALLOWED_FIELDS),
];

const CREATE_VERSION_ALLOWED_FIELDS = ['deliveryType', 'url', 'name'];

export const createDeliverableVersionValidation = [
  body('deliveryType')
    .optional()
    .isIn(Object.values(AttachmentType)).withMessage(`Delivery type must be one of: ${Object.values(AttachmentType).join(', ')}`),
  body('url')
    .optional({ values: 'null' })
    .isURL({
      protocols: ['http', 'https'],
      require_protocol: true,
    }).withMessage('URL must be a valid http(s) link'),
  body('name')
    .optional({ values: 'null' })
    .trim()
    .isLength({ max: 255 }).withMessage('Name must be at most 255 characters'),

  rejectUnknownFields(CREATE_VERSION_ALLOWED_FIELDS),
];

export const approveVersionValidation = [
  rejectUnknownFields([]),
];

export const requestChangesVersionValidation = [
  body('comment')
    .trim()
    .notEmpty().withMessage('Comment is required')
    .isLength({ max: 2000 }).withMessage('Comment must be at most 2000 characters'),

  rejectUnknownFields(['comment']),
];

export const rejectVersionValidation = [
  body('comment')
    .trim()
    .notEmpty().withMessage('Comment is required')
    .isLength({ max: 2000 }).withMessage('Comment must be at most 2000 characters'),

  rejectUnknownFields(['comment']),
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
  query('type')
    .optional()
    .isIn(['ALL', 'TASK', 'SUBTASK']).withMessage('Type must be one of: ALL, TASK, SUBTASK'),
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
  query('completion')
    .optional()
    .isIn(['ongoing', 'completed']).withMessage('Completion must be ongoing or completed'),
  query('workflow')
    .optional()
    .isIn(['revision']).withMessage('Workflow must be revision'),
  query('view')
    .optional()
    .isIn(['hierarchy']).withMessage('View must be hierarchy'),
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
  query('type')
    .optional()
    .isIn(['ALL', 'TASK', 'SUBTASK']).withMessage('Type must be one of: ALL, TASK, SUBTASK'),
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
    .notEmpty().withMessage('Deadline is required').bail()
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

export const rejectTaskValidation = [
  body('reason')
    .trim()
    .notEmpty().withMessage('Reason is required')
    .isLength({ max: 2000 }).withMessage('Reason must be at most 2000 characters'),

  rejectUnknownFields(['reason']),
];

export const createCommentValidation = [
  body('comment')
    .trim()
    .notEmpty().withMessage('Comment is required')
    .isLength({ max: 10000 }).withMessage('Comment must be at most 10000 characters'),

  rejectUnknownFields(['comment']),
];

export const updateCommentValidation = [
  body('comment')
    .trim()
    .notEmpty().withMessage('Comment is required')
    .isLength({ max: 10000 }).withMessage('Comment must be at most 10000 characters'),

  rejectUnknownFields(['comment']),
];

const SUBTASK_CREATE_ALLOWED_FIELDS = [
  'title',
  'description',
  'priority',
  'deadline',
  'assigneeId',
  'statusId',
  'estimatedHours',
  'sortOrder',
];

const SUBTASK_UPDATE_ALLOWED_FIELDS = [
  'title',
  'description',
  'priority',
  'deadline',
  'assigneeId',
  'statusId',
  'progress',
  'estimatedHours',
  'actualHours',
  'completed',
  'sortOrder',
];

export const createSubtaskValidation = [
  body('title')
    .trim()
    .notEmpty().withMessage('Title is required')
    .isLength({ max: 255 }).withMessage('Title must be at most 255 characters'),
  body('description')
    .optional()
    .trim()
    .isLength({ max: 5000 }).withMessage('Description must be at most 5000 characters'),
  body('priority')
    .optional()
    .isIn(Object.values(TaskPriority)).withMessage(`Priority must be one of: ${Object.values(TaskPriority).join(', ')}`),
  body('deadline')
    .notEmpty().withMessage('Deadline is required').bail()
    .isISO8601().withMessage('Deadline must be a valid date'),
  body('assigneeId')
    .optional({ values: 'null' })
    .isInt({ min: 1 }).withMessage('Assignee ID must be a positive integer'),
  body('statusId')
    .optional()
    .isUUID().withMessage('Status ID must be a valid UUID'),
  body('estimatedHours')
    .optional({ values: 'null' })
    .isFloat({ min: 0 }).withMessage('Estimated hours must be a positive number'),
  body('sortOrder')
    .optional()
    .isInt().withMessage('Sort order must be an integer'),

  rejectUnknownFields(SUBTASK_CREATE_ALLOWED_FIELDS),
];

export const updateSubtaskValidation = [
  body('title')
    .optional()
    .trim()
    .notEmpty().withMessage('Title cannot be empty')
    .isLength({ max: 255 }).withMessage('Title must be at most 255 characters'),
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
  body('completed')
    .optional()
    .isBoolean().withMessage('Completed must be a boolean'),
  body('sortOrder')
    .optional()
    .isInt().withMessage('Sort order must be an integer'),

  rejectUnknownFields(SUBTASK_UPDATE_ALLOWED_FIELDS),
];

/** Reopen an approved design: where it goes, the reason, and the status the reviewer saw. */
export const reopenVersionValidation = [
  body('status')
    .isIn(['PENDING_APPROVAL', 'CHANGES_REQUESTED', 'REJECTED']).withMessage('Status must be PENDING_APPROVAL, CHANGES_REQUESTED or REJECTED'),
  body('reason')
    .trim()
    .notEmpty().withMessage('Reason is required')
    .isLength({ max: 2000 }).withMessage('Reason must be at most 2000 characters'),
  body('expectedStatus')
    .equals('APPROVED').withMessage('The design must still be approved to change its decision'),
  body('reopenTask')
    .optional({ values: 'null' })
    .isBoolean().withMessage('reopenTask must be true or false'),
  rejectUnknownFields(['status', 'reason', 'expectedStatus', 'reopenTask']),
];

/** A revision subtask for a rejected or changes-requested design version. */
export const createRevisionSubtaskValidation = [
  body('versionId').isUUID().withMessage('Version is required'),
  body('idempotencyKey')
    .isString().withMessage('The request needs an identifier')
    .isLength({ min: 8, max: 64 }).withMessage('The request identifier must be 8 to 64 characters')
    .matches(/^[A-Za-z0-9_-]+$/).withMessage('The request identifier has invalid characters'),
  body('title')
    .trim()
    .notEmpty().withMessage('Title is required')
    .isLength({ max: 255 }).withMessage('Title must be at most 255 characters'),
  body('description')
    .optional({ values: 'null' })
    .trim()
    .isLength({ max: 5000 }).withMessage('Description must be at most 5000 characters'),
  body('assigneeId').optional({ values: 'null' }).isInt({ min: 1 }).withMessage('Assignee must be a user'),
  body('priority')
    .optional({ values: 'null' })
    .isIn(Object.values(TaskPriority)).withMessage(`Priority must be one of: ${Object.values(TaskPriority).join(', ')}`),
  body('deadline')
    .optional({ values: 'null' })
    .matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('Deadline must be a date (YYYY-MM-DD)'),
  rejectUnknownFields(['versionId', 'idempotencyKey', 'title', 'description', 'assigneeId', 'priority', 'deadline']),
];
