import { Response, NextFunction } from 'express';
import { TaskAuthorizationService } from '../services/task-authorization.service';
import { taskAudience } from '../services/task-notifications.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';

const taskAuthorization = new TaskAuthorizationService();

/** The people who can be @mentioned on a task: everyone who can open it. */
export async function mentionable(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { role, userId, orgId } = req.user!;
    const taskId = req.params.taskId as string;
    const ctx = await taskAuthorization.resolve({ userRole: role, userId, organizationId: orgId, taskId });
    if (!ctx.task || !taskAuthorization.canViewTask(ctx)) {
      sendError(res, 'Task not found', 404);
      return;
    }
    const people = await taskAudience(orgId, taskId);
    sendSuccess(res, people.filter((p) => p.id !== userId), 'Mentionable people fetched');
  } catch (err) {
    if (err instanceof Error && /not found/i.test(err.message)) {
      sendError(res, 'Task not found', 404);
      return;
    }
    next(err);
  }
}
