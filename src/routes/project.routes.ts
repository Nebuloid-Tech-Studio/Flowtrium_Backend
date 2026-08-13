import { Router } from 'express';
import * as projectController from '../controllers/project.controller';
import * as projectMemberController from '../controllers/project-member.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/permission.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  createProjectValidation,
  updateProjectValidation,
  projectIdParam,
  addProjectMemberValidation,
  projectMemberUserIdParam,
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
router.get('/:id/members', requirePermission('VIEW_PROJECTS'), projectIdParam, validate, projectMemberController.list);
router.post('/:id/members', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...addProjectMemberValidation], validate, projectMemberController.add);
router.delete('/:id/members/:userId', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...projectMemberUserIdParam], validate, projectMemberController.remove);

export default router;
