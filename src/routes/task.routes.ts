import { Router } from 'express';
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
  rejectVersionValidation,
  createAnnotationValidation,
} from '../validations/task.validation';

const router = Router();

router.use(authenticate);

router.get('/tasks', globalListTasksValidation, validate, taskController.listGlobal);
router.get('/projects/:projectId/tasks', [...projectIdParam, ...listTasksValidation], validate, taskController.list);
router.post('/projects/:projectId/tasks', [...projectIdParam, ...createTaskValidation], validate, taskController.create);
router.get('/tasks/:taskId', taskIdParam, validate, taskController.getById);
router.patch('/tasks/:taskId', [...taskIdParam, ...updateTaskValidation], validate, taskController.update);
router.delete('/tasks/:taskId', taskIdParam, validate, taskController.remove);

router.post('/tasks/:taskId/review', taskIdParam, validate, taskReviewController.submitForReview);
router.post('/tasks/:taskId/approve', taskIdParam, validate, taskReviewController.approve);
router.post('/tasks/:taskId/reject', [...taskIdParam, ...rejectTaskValidation], validate, taskReviewController.reject);
router.get('/tasks/:taskId/activity', taskIdParam, validate, taskReviewController.activity);

router.get('/tasks/:taskId/comments', taskIdParam, validate, taskCommentController.list);
router.get('/tasks/:taskId/mentionable', taskIdParam, validate, taskMentionController.mentionable);
router.post('/tasks/:taskId/comments', [...taskIdParam, ...createCommentValidation], validate, taskCommentController.create);
router.patch('/tasks/:taskId/comments/:commentId', [...taskIdParam, ...commentIdParam, ...updateCommentValidation], validate, taskCommentController.update);
router.delete('/tasks/:taskId/comments/:commentId', [...taskIdParam, ...commentIdParam], validate, taskCommentController.remove);

router.get('/tasks/:taskId/attachments', taskIdParam, validate, taskAttachmentController.list);
router.post('/tasks/:taskId/attachments/link', [...taskIdParam, ...createLinkValidation], validate, taskAttachmentController.createLink);
router.post('/tasks/:taskId/attachments', taskIdParam, validate, uploadSingleFile, taskAttachmentController.create);
router.get('/tasks/:taskId/attachments/:attachmentId/download', [...taskIdParam, ...attachmentIdParam], validate, taskAttachmentController.download);
router.delete('/tasks/:taskId/attachments/:attachmentId', [...taskIdParam, ...attachmentIdParam], validate, taskAttachmentController.remove);

router.get('/tasks/:taskId/subtasks', taskIdParam, validate, taskSubtaskController.list);
router.get('/tasks/:taskId/subtask-assignees', taskIdParam, validate, taskSubtaskController.assignees);
router.post('/tasks/:taskId/subtasks', [...taskIdParam, ...createSubtaskValidation], validate, taskSubtaskController.create);
router.get('/tasks/:taskId/subtasks/:subtaskId', [...taskIdParam, ...subtaskIdParam], validate, taskSubtaskController.getById);
router.patch('/tasks/:taskId/subtasks/:subtaskId', [...taskIdParam, ...subtaskIdParam, ...updateSubtaskValidation], validate, taskSubtaskController.update);
router.delete('/tasks/:taskId/subtasks/:subtaskId', [...taskIdParam, ...subtaskIdParam], validate, taskSubtaskController.remove);

router.get('/tasks/:taskId/deliverables', taskIdParam, validate, taskDeliverableController.list);
router.post('/tasks/:taskId/deliverables', [...taskIdParam, ...createDeliverableValidation], validate, taskDeliverableController.create);
router.get('/tasks/:taskId/deliverables/:deliverableId', [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.getById);
router.patch('/tasks/:taskId/deliverables/:deliverableId', [...taskIdParam, ...deliverableIdParam, ...updateDeliverableValidation], validate, taskDeliverableController.update);
router.delete('/tasks/:taskId/deliverables/:deliverableId', [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.remove);

router.get('/tasks/:taskId/deliverables/:deliverableId/versions', [...taskIdParam, ...deliverableIdParam], validate, taskDeliverableController.listVersions);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions', [...taskIdParam, ...deliverableIdParam, ...createDeliverableVersionValidation], validate, uploadSingleFile, taskDeliverableController.createVersion);
router.get('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId', [...taskIdParam, ...deliverableIdParam, ...versionIdParam], validate, taskDeliverableController.getVersion);
router.get('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/download', [...taskIdParam, ...deliverableIdParam, ...versionIdParam], validate, taskDeliverableController.downloadVersion);

router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/approve', [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...approveVersionValidation], validate, taskDeliverableController.approve);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/request-changes', [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...requestChangesVersionValidation], validate, taskDeliverableController.requestChanges);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/reject', [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...rejectVersionValidation], validate, taskDeliverableController.reject);

router.get('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/annotations', [...taskIdParam, ...deliverableIdParam, ...versionIdParam], validate, taskDeliverableAnnotationController.list);
router.post('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/annotations', [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...createAnnotationValidation], validate, taskDeliverableAnnotationController.create);
router.delete('/tasks/:taskId/deliverables/:deliverableId/versions/:versionId/annotations/:annotationId', [...taskIdParam, ...deliverableIdParam, ...versionIdParam, ...annotationIdParam], validate, taskDeliverableAnnotationController.remove);

export default router;
