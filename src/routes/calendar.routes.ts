import { Router, Response, NextFunction } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { assertRange, getCalendarItems } from '../services/calendar.service';
import { User } from '../models/user.model';
import { Op } from 'sequelize';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

const router = Router();

router.use(authenticate);

// Flowtrium's own dates (task deadlines, project deadlines, milestones). Works with or without Google Calendar.
router.get('/items', async (req: AuthRequest, res: Response, next: NextFunction) => {
  let range: { from: string; to: string };
  try {
    range = assertRange(req.query.from, req.query.to);
  } catch (err) {
    sendError(res, (err as Error).message, 400);
    return;
  }
  try {
    const { role, userId, orgId } = req.user!;
    const items = await getCalendarItems(role, userId, orgId, range.from, range.to);
    sendSuccess(res, { items }, 'Calendar items fetched');
  } catch (err) {
    next(err);
  }
});

// Colleagues who can be invited to a meeting.
router.get('/people', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { userId, orgId } = req.user!;
    const people = await User.findAll({
      where: { organizationId: orgId, status: 'ACTIVE', id: { [Op.ne]: userId } },
      attributes: ['id', 'name'],
      order: [['name', 'ASC']],
    });
    sendSuccess(res, people.map((p) => ({ id: p.id, name: p.name })), 'People fetched');
  } catch (err) {
    next(err);
  }
});

export default router;
