import { Router } from 'express';
import * as googleCalendarController from '../controllers/google-calendar.controller';
import { authenticate } from '../middlewares/auth.middleware';

const router = Router();

router.post(
  '/connect',
  authenticate,
  googleCalendarController.isConfigured,
  googleCalendarController.connect,
);

router.get(
  '/callback',
  googleCalendarController.callback,
);

router.get(
  '/status',
  authenticate,
  googleCalendarController.status,
);

router.post(
  '/disconnect',
  authenticate,
  googleCalendarController.disconnect,
);

router.get(
  '/calendars',
  authenticate,
  googleCalendarController.listCalendars,
);

router.get(
  '/events',
  authenticate,
  googleCalendarController.listEvents,
);

router.post(
  '/events',
  authenticate,
  googleCalendarController.createEvent,
);

router.patch(
  '/events/:eventId',
  authenticate,
  googleCalendarController.updateEvent,
);

router.delete(
  '/events/:eventId',
  authenticate,
  googleCalendarController.deleteEvent,
);

export default router;
