import { requireModuleOverride } from '../middlewares/permission.middleware';
import { Router } from 'express';
import * as departmentController from '../controllers/department.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  createDepartmentValidation,
  updateDepartmentValidation,
  addDepartmentMembersValidation,
  departmentIdParam,
  userIdParam,
} from '../validations/department.validation';
import { Role } from '../types';

const router = Router();
router.use(authenticate, requireModuleOverride('USERS'));

router.get(
  '/options',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  departmentController.getDepartmentOptions,
);

router.get(
  '/available-users',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  departmentController.getAvailableUsers,
);

router.get(
  '/head-candidates',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  departmentController.getDepartmentHeadCandidates,
);

router.get(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  departmentController.getDepartments,
);

router.get(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE),
  departmentIdParam,
  validate,
  departmentController.getDepartmentById,
);

router.post(
  '/',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  createDepartmentValidation,
  validate,
  departmentController.createDepartment,
);

router.patch(
  '/:id',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  [...departmentIdParam, ...updateDepartmentValidation],
  validate,
  departmentController.updateDepartment,
);

router.post(
  '/:id/members',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  [...departmentIdParam, ...addDepartmentMembersValidation],
  validate,
  departmentController.addDepartmentMembers,
);

router.delete(
  '/:id/members/:userId',
  authenticate,
  authorize(Role.OWNER, Role.ADMIN),
  [...departmentIdParam, ...userIdParam],
  validate,
  departmentController.removeDepartmentMember,
);

router.delete(
  '/:id',
  authenticate,
  authorize(Role.OWNER),
  departmentIdParam,
  validate,
  departmentController.deleteDepartment,
);

export default router;
