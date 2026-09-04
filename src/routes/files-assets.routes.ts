import { Router } from 'express';
import * as filesAssetsController from '../controllers/files-assets.controller';
import { authenticate } from '../middlewares/auth.middleware';

const router = Router();

router.use(authenticate);

router.get('/', filesAssetsController.list);
router.get('/projects', filesAssetsController.listProjects);
router.get('/projects/:projectId/tasks', filesAssetsController.listTasks);
router.get('/tasks/:taskId/files', filesAssetsController.listTaskFiles);

export default router;
