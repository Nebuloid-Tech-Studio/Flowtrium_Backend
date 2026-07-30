import { Router } from 'express';
import * as projectController from '../controllers/project.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/permission.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  createProjectValidation,
  updateProjectValidation,
  projectIdParam,
} from '../validations/project.validation';
import { AccessLevel } from '../types';

const router = Router();

router.use(authenticate);

router.get('/create', requirePermission('CREATE_PROJECTS', AccessLevel.CREATE_UPDATE), projectController.getCreateData);
router.post('/', requirePermission('CREATE_PROJECTS', AccessLevel.CREATE_UPDATE), createProjectValidation, validate, projectController.create);
router.get('/', requirePermission('VIEW_PROJECTS'), projectController.list);
router.get('/:id', requirePermission('VIEW_PROJECTS'), projectIdParam, validate, projectController.getById);
router.patch('/:id', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...updateProjectValidation], validate, projectController.update);
router.delete('/:id', requirePermission('DELETE_PROJECTS', AccessLevel.FULL), projectIdParam, validate, projectController.remove);

export default router;
