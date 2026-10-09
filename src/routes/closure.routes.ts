import { Router } from 'express';
import * as closureController from '../controllers/closure.controller';
import { authenticateClosure } from '../middlewares/auth.middleware';
import { rateLimit } from '../middlewares/rate-limit.middleware';

const router = Router();

router.use(authenticateClosure);

const exportLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many downloads. Please wait a few minutes and try again.',
});

router.get('/status', closureController.getStatus);
router.get('/export', exportLimit, closureController.downloadExport);
router.post('/delete', closureController.deleteNow);

export default router;
