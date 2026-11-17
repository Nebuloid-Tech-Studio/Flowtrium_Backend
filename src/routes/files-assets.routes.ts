import { Router } from 'express';
import { param } from 'express-validator';
import * as filesAssetsController from '../controllers/files-assets.controller';
import * as projectFiles from '../controllers/project-attachment.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requireModuleOverride } from '../middlewares/permission.middleware';
import { uploadSingleFile } from '../middlewares/upload.middleware';
import { validate } from '../middlewares/validation.middleware';
import { projectIdParam } from '../validations/project.validation';

const router = Router();

router.use(authenticate);
router.use(requirePermission('VIEW_FILES'));
router.use(requireModuleOverride('FILES'));

const fileIdParam = [param('attachmentId').isUUID().withMessage('Invalid file ID')];
const folderIdParam = [param('folderId').isUUID().withMessage('Invalid folder ID')];

router.get('/', filesAssetsController.list);
router.get('/search', filesAssetsController.search);
router.get('/projects', filesAssetsController.listProjects);
router.get('/projects/:projectId/tasks', filesAssetsController.listTasks);
router.get('/tasks/:taskId/files', filesAssetsController.listTaskFiles);

// A project's own files: folders, versions and moving between folders.
router.get('/projects/:id/files', projectIdParam, validate, projectFiles.listFiles);
router.post('/projects/:id/files', projectIdParam, validate, uploadSingleFile, projectFiles.create);
router.get('/projects/:id/files/:attachmentId/download', [...projectIdParam, ...fileIdParam], validate, projectFiles.download);
router.get('/projects/:id/files/:attachmentId/versions', [...projectIdParam, ...fileIdParam], validate, projectFiles.listVersions);
router.post('/projects/:id/files/:attachmentId/versions', [...projectIdParam, ...fileIdParam], validate, uploadSingleFile, projectFiles.uploadVersion);
router.patch('/projects/:id/files/:attachmentId', [...projectIdParam, ...fileIdParam], validate, projectFiles.move);
router.delete('/projects/:id/files/:attachmentId', [...projectIdParam, ...fileIdParam], validate, projectFiles.remove);
router.post('/projects/:id/folders', projectIdParam, validate, projectFiles.createFolder);
router.patch('/projects/:id/folders/:folderId', [...projectIdParam, ...folderIdParam], validate, projectFiles.renameFolder);
router.delete('/projects/:id/folders/:folderId', [...projectIdParam, ...folderIdParam], validate, projectFiles.deleteFolder);

export default router;
