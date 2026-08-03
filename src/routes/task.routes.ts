import { Router } from 'express';
import * as taskController from '../controllers/task.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  projectIdParam,
  taskIdParam,
  listTasksValidation,
  globalListTasksValidation,
  createTaskValidation,
  updateTaskValidation,
} from '../validations/task.validation';

const router = Router();

router.use(authenticate);

router.get('/tasks', globalListTasksValidation, validate, taskController.listGlobal);
router.get('/projects/:projectId/tasks', [...projectIdParam, ...listTasksValidation], validate, taskController.list);
router.post('/projects/:projectId/tasks', [...projectIdParam, ...createTaskValidation], validate, taskController.create);
router.get('/tasks/:taskId', taskIdParam, validate, taskController.getById);
router.patch('/tasks/:taskId', [...taskIdParam, ...updateTaskValidation], validate, taskController.update);
router.delete('/tasks/:taskId', taskIdParam, validate, taskController.remove);

export default router;
