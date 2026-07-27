import { Router } from 'express';
import * as projectController from '../controllers/project.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  createProjectValidation,
  updateProjectValidation,
  projectIdParam,
} from '../validations/project.validation';
import { Role } from '../types';

const router = Router();

router.use(authenticate);
router.use(authorize(Role.OWNER, Role.MANAGER));

router.get('/create', projectController.getCreateData);
router.post('/', createProjectValidation, validate, projectController.create);
router.get('/', projectController.list);
router.get('/:id', projectIdParam, validate, projectController.getById);
router.patch('/:id', [...projectIdParam, ...updateProjectValidation], validate, projectController.update);
router.delete('/:id', projectIdParam, validate, projectController.remove);

export default router;
