import { Response, NextFunction } from 'express';
import * as taskSubtaskService from '../services/task-subtask.service';
import { sendSuccess } from '../utils/response';
import { handleTaskServiceError } from '../utils/task-service-error';
import { AuthRequest } from '../types';

export async function assignees(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const people = await taskSubtaskService.listSubtaskAssignees(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, people, 'Subtask assignees fetched');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const subtasks = await taskSubtaskService.listSubtasks(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, subtasks, 'Subtasks fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function getById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const subtask = await taskSubtaskService.getSubtask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.subtaskId as string,
    );
    sendSuccess(res, subtask, 'Subtask fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const subtask = await taskSubtaskService.createSubtask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      {
        title: req.body.title as string,
        description: req.body.description as string | undefined,
        priority: req.body.priority as never,
        deadline: req.body.deadline as string | null | undefined,
        assigneeId: req.body.assigneeId as number | null | undefined,
        statusId: req.body.statusId as string | undefined,
        estimatedHours: req.body.estimatedHours as number | null | undefined,
        sortOrder: req.body.sortOrder as number | undefined,
      },
    );
    sendSuccess(res, subtask, 'Subtask created successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const subtask = await taskSubtaskService.updateSubtask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.subtaskId as string,
      {
        title: req.body.title as string | undefined,
        description: req.body.description as string | undefined,
        priority: req.body.priority as never,
        deadline: req.body.deadline as string | null | undefined,
        assigneeId: req.body.assigneeId as number | null | undefined,
        statusId: req.body.statusId as string | undefined,
        progress: req.body.progress as number | undefined,
        estimatedHours: req.body.estimatedHours as number | null | undefined,
        actualHours: req.body.actualHours as number | null | undefined,
        completed: req.body.completed as boolean | undefined,
        sortOrder: req.body.sortOrder as number | undefined,
      },
    );
    sendSuccess(res, subtask, 'Subtask updated successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await taskSubtaskService.deleteSubtask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.subtaskId as string,
    );
    sendSuccess(res, null, 'Subtask deleted successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}