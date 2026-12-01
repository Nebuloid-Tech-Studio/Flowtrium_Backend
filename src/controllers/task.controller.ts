import { Response, NextFunction } from 'express';
import * as taskService from '../services/task.service';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../types';
import { STATUS_RULE_MESSAGES } from '../services/task-status-rules';
import { SubtaskDeadlineError } from '../services/subtask-deadline-rules';

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search, type, statusId, priority, departmentId, assigneeId } = req.query;
    const result = await taskService.getTasksByProject(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.projectId as string,
      {
        page: page ? Number(page) : undefined,
        limit: limit ? Number(limit) : undefined,
        search: search as string | undefined,
        type: type as 'ALL' | 'TASK' | 'SUBTASK' | undefined,
        statusId: statusId as string | undefined,
        priority: priority as string | undefined,
        departmentId: departmentId ? Number(departmentId) : undefined,
        assigneeId: assigneeId ? Number(assigneeId) : undefined,
      },
    );
    sendSuccess(res, result, 'Tasks fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Project not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}

export async function listGlobal(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit, search, projectId, type, statusId, priority, departmentId, assigneeId, dueDate } = req.query;
    const overdue = req.query.overdue as string | boolean | undefined;
    const result = await taskService.getGlobalTasks(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      {
        page: page ? Number(page) : undefined,
        limit: limit ? Number(limit) : undefined,
        search: search as string | undefined,
        projectId: projectId as string | undefined,
        type: type as 'ALL' | 'TASK' | 'SUBTASK' | undefined,
        statusId: statusId as string | undefined,
        priority: priority as string | undefined,
        departmentId: departmentId ? Number(departmentId) : undefined,
        assigneeId: assigneeId ? Number(assigneeId) : undefined,
        dueDate: dueDate as string | undefined,
      completion: req.query.completion as 'ongoing' | 'completed' | undefined,
      workflow: req.query.workflow as 'revision' | undefined,
      view: req.query.view as 'hierarchy' | undefined,
        needsMyReview: req.query.needsMyReview === 'true',
        overdue: overdue === 'true' || overdue === true,
      },
    );
    sendSuccess(res, result, 'Tasks fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}

export async function getById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const task = await taskService.getTaskById(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, task, 'Task fetched successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Task not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const task = await taskService.createTask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.projectId as string,
      req.body,
    );
    sendSuccess(res, task, 'Task created successfully', 201);
  } catch (err) {
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    if (
      err instanceof Error &&
      (err.message === taskService.STATUS_COMPLETE_BLOCKED || STATUS_RULE_MESSAGES.includes(err.message))
    ) {
      sendError(res, err.message, 400);
      return;
    }
    if (err instanceof Error && (err.message === 'Project not found' || err.message === 'Department not found in your organization' || err.message === 'Assignee not found in your organization' || err.message === 'Task status not found in your organization' || err.message === 'No task status found. Please create a task status first.')) {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const task = await taskService.updateTask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.body,
    );
    sendSuccess(res, task, 'Task updated successfully');
  } catch (err) {
    // A deadline that would break the subtask and parent rule is a 400 with its own message.
    if (err instanceof SubtaskDeadlineError) {
      sendError(res, err.message, 400);
      return;
    }
    if (err instanceof Error && err.message === 'Task not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    if (
      err instanceof Error &&
      (err.message === taskService.STATUS_COMPLETE_BLOCKED ||
        STATUS_RULE_MESSAGES.includes(err.message) ||
        err.message === taskService.DEADLINE_REQUIRED)
    ) {
      sendError(res, err.message, 400);
      return;
    }
    if (err instanceof Error && (err.message === 'Department not found in your organization' || err.message === 'Assignee not found in your organization' || err.message === 'Task status not found in your organization')) {
      sendError(res, err.message, 404);
      return;
    }
    next(err);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await taskService.deleteTask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, null, 'Task deleted successfully');
  } catch (err) {
    if (err instanceof Error && err.message === 'Task not found') {
      sendError(res, err.message, 404);
      return;
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      sendError(res, err.message, 403);
      return;
    }
    next(err);
  }
}
