import { requireModuleOverride } from '../middlewares/permission.middleware';
import { Router } from 'express';
import { uploadSingleImage } from '../middlewares/upload.middleware';
import * as organizationController from '../controllers/organization.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import {
  createOrganizationValidation,
  updateOrganizationValidation,
  upsertScheduleValidation,
  updateWorkingDaysValidation,
  createHolidayValidation,
  updateHolidayValidation,
  holidayIdParam,
} from '../validations/organization.validation';
import { Role } from '../types';

const router = Router();
router.use(authenticate, requireModuleOverride('SETTINGS'));

router.get('/', authenticate, organizationController.get);

router.post(
  '/',
  authenticate,
  authorize(Role.OWNER),
  createOrganizationValidation,
  validate,
  organizationController.create,
);

router.patch(
  '/',
  authenticate,
  authorize(Role.OWNER),
  updateOrganizationValidation,
  validate,
  organizationController.update,
);

router.post('/logo', authenticate, authorize(Role.OWNER), uploadSingleImage, organizationController.uploadLogo);
router.delete('/logo', authenticate, authorize(Role.OWNER), organizationController.removeLogo);

router.get('/working-schedule', authenticate, organizationController.getSchedule);

router.patch(
  '/working-schedule',
  authenticate,
  authorize(Role.OWNER),
  upsertScheduleValidation,
  validate,
  organizationController.upsertSchedule,
);

router.get('/working-days', authenticate, organizationController.getWorkingDays);

router.patch(
  '/working-days',
  authenticate,
  authorize(Role.OWNER),
  updateWorkingDaysValidation,
  validate,
  organizationController.updateWorkingDays,
);

router.get('/holidays', authenticate, organizationController.getHolidays);

router.post(
  '/holidays',
  authenticate,
  authorize(Role.OWNER),
  createHolidayValidation,
  validate,
  organizationController.createHoliday,
);

router.patch(
  '/holidays/:id',
  authenticate,
  authorize(Role.OWNER),
  [...holidayIdParam, ...updateHolidayValidation],
  validate,
  organizationController.updateHoliday,
);

router.delete(
  '/holidays/:id',
  authenticate,
  authorize(Role.OWNER),
  holidayIdParam,
  validate,
  organizationController.deleteHoliday,
);

export default router;
