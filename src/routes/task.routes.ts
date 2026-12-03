import { Router } from 'express';
import { requirePermission, requirePermissionOverride } from '../middlewares/permission.middleware';
import { AccessLevel } from '../types';
import * as taskController from '../controllers/task.controller';
import * as taskReviewController from '../controllers/task-review.controller';
import * as taskCommentController from '../controllers/task-comment.controller';
import * as taskMentionController from '../controllers/task-mention.controller';
import * as taskAttachmentController from '../controllers/task-attachment.controller';
import * as taskSubtaskController from '../controllers/task-subtask.controller';
import * as taskDeliverableController from '../controllers/task-deliverable.controller';
import * as taskDeliverableAnnotationController from '../controllers/task-deliverable-annotation.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validation.middleware';
import { uploadSingleFile } from '../middlewares/upload.middleware';
import {
  projectIdParam,
  taskIdParam,
  commentIdParam,
  attachmentIdParam,
  subtaskIdParam,
  deliverableIdParam,
  versionIdParam,
  annotationIdParam,
  listTasksValidation,
  globalListTasksValidation,
  createTaskValidation,
  updateTaskValidation,
  rejectTaskValidation,
  createCommentValidation,
  updateCommentValidation,
  createSubtaskValidation,
  updateSubtaskValidation,
  createLinkValidation,
  createDeliverableValidation,
  updateDeliverableValidation,
  createDeliverableVersionValidation,
  approveVersionValidation,
  requestChangesVersionValidation,
  reopenVersionValidation,
  requestRevisionValidation,
  rejectVersionValidation,
  createAnnotationValidation,
} from '../validations/task.validation';

const router = Router();

router.use(authenticate);
router.use('/tasks', requirePermission('VIEW_TASKS'));
router.use('/projects/:projectId/tasks', requirePermission('VIEW_TASKS'));

router.get('/tasks', globalListTasksValidation, validate, taskController.listGlobal);
router.get('/projects/:projectId/tasks', [...projectIdParam, ...listTasksValidation], validate, taskController.list);
router.post('/projects/:projectId/tasks', requirePermissionOverride('CREATE_TASKS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...createTaskValidation], validate, taskController.create);
router.get('/tasks/:taskId', taskIdParam, validate, taskController.getById);
router.patch('/tasks/:taskId', requirePermissionOverride('EDIT_TASKS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...updateTaskValidation], validate, taskController.update);
router.delete('/tasks/:taskId', requirePermissionOverride('DELETE_TASKS', AccessLevel.FULL), taskIdParam, validate, taskController.remove);

router.post('/tasks/:taskId/review', requirePermissionOverride('CREATE_APPROVALS', AccessLevel.CREATE_UPDATE), taskIdParam, validate, taskReviewController.submitForReview);
router.post('/tasks/:taskId/approve', requirePermissionOverride('EDIT_APPROVALS', AccessLevel.CREATE_UPDATE), taskIdParam, validate, taskReviewController.approve);
router.post('/tasks/:taskId/reject', requirePermissionOverride('EDIT_APPROVALS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...rejectTaskValidation], validate, taskReviewController.reject);
router.get('/tasks/:taskId/activity', taskIdParam, validate, taskReviewController.activity);

router.get('/tasks/:taskId/comments', taskIdParam, validate, taskCommentController.list);
router.get('/tasks/:taskId/mentionable', taskIdParam, validate, taskMentionController.mentionable);
router.post('/tasks/:taskId/comments', requirePermissionOverride('CREATE_TASKS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...createCommentValidation], validate, taskCommentController.create);
router.patch('/tasks/:taskId/comments/:commentId', requirePermissionOverride('EDIT_TASKS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...commentIdParam, ...updateCommentValidation], validate, taskCommentController.update);
router.delete('/tasks/:taskId/comments/:commentId', requirePermissionOverride('DELETE_TASKS', AccessLevel.FULL), [...taskIdParam, ...commentIdParam], validate, taskCommentController.remove);

router.get('/tasks/:taskId/attachments', taskIdParam, validate, taskAttachmentController.list);
router.post('/tasks/:taskId/attachments/link', requirePermissionOverride('CREATE_FILES', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...createLinkValidation], validate, taskAttachmentController.createLink);
router.post('/tasks/:taskId/attachments', requirePermissionOverride('CREATE_FILES', AccessLevel.CREATE_UPDATE), taskIdParam, validate, uploadSingleFile, taskAttachmentController.create);
router.get('/tasks/:taskId/attachments/:attachmentId/download', [...taskIdParam, ...attachmentIdParam], validate, taskAttachmentController.download);
router.delete('/tasks/:taskId/attachments/:attachmentId', requirePermissionOverride('DELETE_FILES', AccessLevel.FULL), [...taskIdParam, ...attachmentIdParam], validate, taskAttachmentController.remove);

router.get('/tasks/:taskId/subtasks', taskIdParam, validate, taskSubtaskController.list);
router.get('/tasks/:taskId/subtask-assignees', taskIdParam, validate, taskSubtaskController.assignees);
router.post('/tasks/:taskId/subtasks', requirePermissionOverride('CREATE_TASKS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...createSubtaskValidation], validate, taskSubtaskController.create);
router.get('/tasks/:taskId/subtasks/:subtaskId', [...taskIdParam, ...subtaskIdParam], validate, taskSubtaskController.getById);
router.patch('/tasks/:taskId/subtasks/:subtaskId', requirePermissionOverride('EDIT_TASKS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...subtaskIdParam, ...updateSubtaskValidation], validate, taskSubtaskController.update);
router.delete('/tasks/:taskId/subtasks/:subtaskId', requirePermissionOverride('DELETE_TASKS', AccessLevel.FULL), [...taskIdParam, ...subtaskIdParam], validate, taskSubtaskController.remove);

router.get('/tasks/:taskId/deliverables', taskIdParam, validate, taskDeliverableController.list);
router.post('/tasks/:taskId/deliverables', requirePermissionOverride('CREATE_FILES', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...createDeliverableValidation], validate, taskDeliverableController.create);
router.get('/tasks/:taskId/deliverables/:deliverableId', [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.getById);
router.patch('/tasks/:taskId/deliverables/:deliverableId', requirePermissionOverride('EDIT_FILES', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam, ...updateDeliverableValidation], validate, taskDeliverableController.update);
router.delete('/tasks/:taskId/deliverables/:deliverableId', requirePermissionOverride('DELETE_FILES', AccessLevel.FULL), [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.remove);

// Discarding your own unsubmitted draft needs the same permission as uploading it, not the right to delete files.
router.delete('/tasks/:taskId/deliverables/:deliverableId/draft', requirePermissionOverride('CREATE_FILES', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.removeDraft);

router.get('/tasks/:taskId/deliverables/:deliverableId/versions', [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.listVersions);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions', requirePermissionOverride('CREATE_FILES', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam, ...createDeliverableVersionValidation], validate, uploadSingleFile, taskDeliverableController.createVersion);
router.get('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId', [...taskIdParam, ...deliverableIdParam, ...versionIdParam], validate, taskDeliverableController.getVersion);
router.get('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/download', [...taskIdParam, ...deliverableIdParam, ...versionIdParam], validate, taskDeliverableController.downloadVersion);

router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/integrate', [...taskIdParam, ...deliverableIdParam, ...versionIdParam], validate, taskDeliverableController.integrate);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/approve',requirePermissionOverride('EDIT_APPROVALS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...approveVersionValidation], validate, taskDeliverableController.approve);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/request-changes', requirePermissionOverride('EDIT_APPROVALS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...requestChangesVersionValidation], validate, taskDeliverableController.requestChanges);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/reject', requirePermissionOverride('EDIT_APPROVALS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...rejectVersionValidation], validate, taskDeliverableController.reject);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/reopen', requirePermissionOverride('EDIT_APPROVALS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...reopenVersionValidation], validate, taskDeliverableController.reopenVersion);
router.get('/tasks/:taskId/deliverables/:deliverableId/revision-subtasks', [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.listRevisionSubtasks);
router.post('/tasks/:taskId/deliverables/:deliverableId/withdraw', requirePermissionOverride('EDIT_TASKS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.withdraw);
router.post('/tasks/:taskId/deliverables/:deliverableId/return-to-contributor', requirePermissionOverride('EDIT_TASKS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.returnToContributor);
router.post('/tasks/:taskId/revisions', requirePermissionOverride('EDIT_TASKS', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...requestRevisionValidation], validate, taskDeliverableController.requestRevision);
router.get('/tasks/:taskId/work-history', taskIdParam, validate, taskDeliverableController.workHistory);
router.get('/tasks/:taskId/subtask-revisions', [...taskIdParam], validate, taskDeliverableController.listSubtaskRevisions);

router.get('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/annotations', [...taskIdParam, ...deliverableIdParam, ...versionIdParam], validate, taskDeliverableAnnotationController.list);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/annotations', requirePermissionOverride('CREATE_FILES', AccessLevel.CREATE_UPDATE), [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...createAnnotationValidation], validate, taskDeliverableAnnotationController.create);
router.delete('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/annotations/:annotationId', requirePermissionOverride('DELETE_FILES', AccessLevel.FULL), [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...annotationIdParam], validate, taskDeliverableAnnotationController.remove);

export default router;
