import { Router } from 'express';
import * as taskController from '../controllers/task.controller';
import * as taskReviewController from '../controllers/task-review.controller';
import * as taskCommentController from '../controllers/task-comment.controller';
import * as taskAttachmentController from '../controllers/task-attachment.controller';
import * as taskSubtaskController from '../controllers/task-subtask.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validation.middleware';
import { uploadSingleFile } from '../middlewares/upload.middleware';
import {
  projectIdParam,
  taskIdParam,
  commentIdParam,
  attachmentIdParam,
  subtaskIdParam,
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
router.post('/tasks/:taskId/comments', [...taskIdParam, ...createCommentValidation], validate, taskCommentController.create);
router.patch('/tasks/:taskId/comments/:commentId', [...taskIdParam, ...commentIdParam, ...updateCommentValidation], validate, taskCommentController.update);
router.delete('/tasks/:taskId/comments/:commentId', [...taskIdParam, ...commentIdParam], validate, taskCommentController.remove);

router.get('/tasks/:taskId/attachments', taskIdParam, validate, taskAttachmentController.list);
router.post('/tasks/:taskId/attachments/link', [...taskIdParam, ...createLinkValidation], validate, taskAttachmentController.createLink);
router.post('/tasks/:taskId/attachments', taskIdParam, validate, uploadSingleFile, taskAttachmentController.create);
router.delete('/tasks/:taskId/attachments/:attachmentId', [...taskIdParam, ...attachmentIdParam], validate, taskAttachmentController.remove);

router.get('/tasks/:taskId/subtasks', taskIdParam, validate, taskSubtaskController.list);
router.post('/tasks/:taskId/subtasks', [...taskIdParam, ...createSubtaskValidation], validate, taskSubtaskController.create);
router.get('/tasks/:taskId/subtasks/:subtaskId', [...taskIdParam, ...subtaskIdParam], validate, taskSubtaskController.getById);
router.patch('/tasks/:taskId/subtasks/:subtaskId', [...taskIdParam, ...subtaskIdParam, ...updateSubtaskValidation], validate, taskSubtaskController.update);
router.delete('/tasks/:taskId/subtasks/:subtaskId', [...taskIdParam, ...subtaskIdParam], validate, taskSubtaskController.remove);

export default router;
