import { Response, NextFunction } from 'express';
import * as taskDeliverableAnnotationService from '../services/task-deliverable-annotation.service';
import { sendSuccess } from '../utils/response';
import { handleTaskServiceError } from '../utils/task-service-error';
import { AuthRequest } from '../types';

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const annotations = await taskDeliverableAnnotationService.listAnnotations(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
    );
    sendSuccess(res, annotations, 'Annotations fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { x, y, comment } = req.body;
    const annotation = await taskDeliverableAnnotationService.createAnnotation(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
      { x, y, comment },
    );
    sendSuccess(res, annotation, 'Annotation created successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await taskDeliverableAnnotationService.deleteAnnotation(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
      req.params.annotationId as string,
    );
    sendSuccess(res, null, 'Annotation deleted successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}