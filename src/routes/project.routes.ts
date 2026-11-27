import { Router } from 'express';
import * as projectController from '../controllers/project.controller';
import * as projectMemberController from '../controllers/project-member.controller';
import * as milestoneController from '../controllers/project-milestone.controller';
import * as coManagerController from '../controllers/project-co-manager.controller';
import * as projectAttachmentController from '../controllers/project-attachment.controller';
import { createMilestoneValidation, updateMilestoneValidation, milestoneIdParam } from '../validations/project-milestone.validation';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requirePermissionOverride } from '../middlewares/permission.middleware';
import { uploadSingleFile } from '../middlewares/upload.middleware';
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
// Viewing is decided per project in the service: staff see the projects they are on or hold tasks in.
router.get('/', projectController.list);
// The page's cards, counted across every project the viewer may open. Declared before "/:id".
router.get('/summary', projectController.summary);
// The projects offered in the new task form. Declared before "/:id".
router.get('/task-creation-options', projectController.taskCreationOptions);
router.get('/:id', projectIdParam, validate, projectController.getById);
router.patch('/:id', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...updateProjectValidation], validate, projectController.update);
router.delete('/:id', requirePermission('DELETE_PROJECTS', AccessLevel.FULL), projectIdParam, validate, projectController.remove);
router.get('/:id/members', projectIdParam, validate, projectMemberController.list);
router.post('/:id/members', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...addProjectMemberValidation], validate, projectMemberController.add);
router.delete('/:id/members/:userId', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...projectMemberUserIdParam], validate, projectMemberController.remove);
router.get('/:id/co-managers', requirePermission('VIEW_PROJECTS'), projectIdParam, validate, coManagerController.list);
router.get('/:id/co-manager-candidates', requirePermission('VIEW_PROJECTS'), projectIdParam, validate, coManagerController.candidates);
router.post('/:id/co-managers',requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), projectIdParam, validate, coManagerController.add);
router.patch('/:id/co-managers/:userId', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...projectMemberUserIdParam], validate, coManagerController.update);
router.delete('/:id/co-managers/:userId', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...projectMemberUserIdParam], validate, coManagerController.remove);
router.get('/:id/deletion-requests', requirePermission('VIEW_PROJECTS'), projectIdParam, validate, coManagerController.listDeletionRequests);
router.post('/:id/deletion-requests', requirePermission('VIEW_PROJECTS'), projectIdParam, validate, coManagerController.requestDeletion);
router.post('/:id/deletion-requests/:requestId/approve', requirePermission('DELETE_PROJECTS', AccessLevel.FULL), projectIdParam, validate, coManagerController.approveDeletion);
router.post('/:id/deletion-requests/:requestId/reject', requirePermission('DELETE_PROJECTS', AccessLevel.FULL), projectIdParam, validate, coManagerController.rejectDeletion);
router.get('/:id/milestones', projectIdParam, validate, milestoneController.list);
router.post('/:id/milestones', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...createMilestoneValidation], validate, milestoneController.create);
router.patch('/:id/milestones/:milestoneId', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...milestoneIdParam, ...updateMilestoneValidation], validate, milestoneController.update);
router.delete('/:id/milestones/:milestoneId', requirePermission('EDIT_PROJECTS', AccessLevel.CREATE_UPDATE), [...projectIdParam, ...milestoneIdParam], validate, milestoneController.remove);
router.get('/:id/attachments', requirePermissionOverride('VIEW_FILES', AccessLevel.VIEW), requirePermission('VIEW_PROJECTS'), projectIdParam, validate, projectAttachmentController.list);
router.post('/:id/attachments', requirePermissionOverride('CREATE_FILES', AccessLevel.CREATE_UPDATE), requirePermission('VIEW_PROJECTS'), projectIdParam, validate, uploadSingleFile, projectAttachmentController.create);
router.get('/:id/attachments/:attachmentId/download', requirePermissionOverride('VIEW_FILES', AccessLevel.VIEW), requirePermission('VIEW_PROJECTS'), projectIdParam, validate, projectAttachmentController.download);
router.delete('/:id/attachments/:attachmentId', requirePermissionOverride('DELETE_FILES', AccessLevel.FULL), requirePermission('VIEW_PROJECTS'), projectIdParam, validate, projectAttachmentController.remove);

export default router;
