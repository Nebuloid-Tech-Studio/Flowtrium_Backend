import { Response, NextFunction } from 'express';
import * as taskDeliverableService from '../services/task-deliverable.service';
import { integrateSubtaskDesign } from '../services/task-integration.service';
import { sendSuccess, sendError } from '../utils/response';
import { handleTaskServiceError } from '../utils/task-service-error';
import { sanitizeDownloadFilename } from '../utils/sanitize-filename';
import { AuthRequest } from '../types';

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const deliverables = await taskDeliverableService.listDeliverables(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, deliverables, 'Deliverables fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const deliverable = await taskDeliverableService.createDeliverable(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.body,
    );
    sendSuccess(res, deliverable, 'Deliverable created successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function getById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const deliverable = await taskDeliverableService.getDeliverable(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
    );
    sendSuccess(res, deliverable, 'Deliverable fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const deliverable = await taskDeliverableService.updateDeliverable(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.body,
    );
    sendSuccess(res, deliverable, 'Deliverable updated successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await taskDeliverableService.deleteDeliverable(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
    );
    sendSuccess(res, null, 'Deliverable deleted successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function removeDraft(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await taskDeliverableService.removeDraft(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
    );
    sendSuccess(res, null, 'Draft removed');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function listVersions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const versions = await taskDeliverableService.listVersions(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
    );
    sendSuccess(res, versions, 'Versions fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function createVersion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.file && !req.body?.url) {
      sendError(res, 'A file or URL is required', 422);
      return;
    }
    const version = await taskDeliverableService.createVersion(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      {
        file: req.file,
        deliveryType: req.body?.deliveryType,
        url: req.body?.url,
        name: req.body?.name,
      },
    );
    sendSuccess(res, version, 'Version created successfully', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function getVersion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const version = await taskDeliverableService.getVersion(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
    );
    sendSuccess(res, version, 'Version fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function approve(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const version = await taskDeliverableService.approveVersion(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
    );
    sendSuccess(res, version, 'Deliverable version approved');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function requestChanges(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const version = await taskDeliverableService.requestChangesVersion(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
      req.body.comment as string,
    );
    sendSuccess(res, version, 'Changes requested on deliverable version');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function reject(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const version = await taskDeliverableService.rejectVersion(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
      req.body.comment as string,
    );
    sendSuccess(res, version, 'Deliverable version rejected');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function downloadVersion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const isPreview = req.query.preview !== undefined;

    console.log('[DeliverableDownload] request received:', JSON.stringify({
      taskId: req.params.taskId,
      deliverableId: req.params.deliverableId,
      versionId: req.params.versionId,
      isPreview,
      userId: req.user!.userId,
      orgId: req.user!.orgId,
    }));

    const result = await taskDeliverableService.downloadVersion(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
    );

    if ('stream' in result) {
      const safeName = sanitizeDownloadFilename(result.fileName);
      console.log('[DeliverableDownload] streaming drive file:', JSON.stringify({
        mimeType: result.mimeType,
        fileName: safeName,
        disposition: isPreview ? 'inline' : 'attachment',
      }));
      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Content-Disposition', isPreview ? `inline; filename="${safeName}"` : `attachment; filename="${safeName}"`);
      result.stream.on('error', (err) => {
        console.error('[DeliverableDownload] stream error:', err.message);
        if (!res.headersSent) {
          sendError(res, 'Stream error during download', 500);
        } else {
          res.destroy();
        }
      });
      result.stream.pipe(res);
    } else if ('filePath' in result) {
      console.log('[DeliverableDownload] serving local file:', result.filePath);
      // Private design files live in a dot folder, which sendFile would otherwise refuse. Access was checked above.
      res.sendFile(result.filePath, { dotfiles: 'allow' });
    } else {
      console.error('[DeliverableDownload] file not available');
      sendError(res, 'File not available for download', 404);
    }
  } catch (err) {
    console.error('[DeliverableDownload] error:', (err as Error).message);
    handleTaskServiceError(err, res, next);
  }
}

/** A subtask's approved design, copied into its parent task. The :taskId here is the subtask. */
export async function integrate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await integrateSubtaskDesign(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
    );
    sendSuccess(res, result, 'Design integrated into the parent task', 201);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function reopenVersion(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const version = await taskDeliverableService.reopenVersionDecision(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      req.params.versionId as string,
      {
        status: req.body.status as string,
        reason: req.body.reason as string,
        expectedStatus: req.body.expectedStatus as string,
        reopenTask: req.body.reopenTask === true,
      },
    );
    sendSuccess(res, version, 'Design decision changed');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function createRevisionSubtask(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    // Loaded on the first request, so importing this controller does not pull in the revision service and the modules it needs.
    const designRevisionSubtaskService = await import('../services/design-revision-subtask.service');
    const created = await designRevisionSubtaskService.createRevisionSubtask(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
      {
        versionId: req.body.versionId as string,
        idempotencyKey: req.body.idempotencyKey as string,
        title: req.body.title as string,
        description: (req.body.description as string | null | undefined) ?? null,
        assigneeId: (req.body.assigneeId as number | null | undefined) ?? null,
        priority: req.body.priority as string | undefined,
        deadline: (req.body.deadline as string | null | undefined) ?? null,
      },
    );
    // A retry with the same key returns what the first request created, and creates nothing.
    sendSuccess(res, created, created.created ? 'Revision subtask created' : 'Revision subtask already created', created.created ? 201 : 200);
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

export async function listRevisionSubtasks(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const designRevisionSubtaskService = await import('../services/design-revision-subtask.service');
    const rows = await designRevisionSubtaskService.listRevisionSubtasks(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
    );
    sendSuccess(res, rows, 'Revision subtasks fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

/** The assignee removes a rejected or changes-requested design from the submission, or withdraws it from review. */
export async function withdraw(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const design = await taskDeliverableService.withdrawDesign(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
    );
    sendSuccess(res, design, 'Design removed from the submission');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

/** The parent task's assignee returns a rejected subtask design to its original contributor, with the reviewer's feedback. */
export async function returnToContributor(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await taskDeliverableService.returnDesignToContributor(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
      req.params.deliverableId as string,
    );
    sendSuccess(res, result, 'Subtask returned to its contributor');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}

/** The eligible subtask designs under this task, for its assignee: the rejected or sent-back designs of its subtasks. */
export async function listSubtaskRevisions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await taskDeliverableService.listParentSubtaskRevisions(
      req.user!.role,
      req.user!.userId,
      req.user!.orgId,
      req.params.taskId as string,
    );
    sendSuccess(res, rows, 'Subtask designs to revise fetched successfully');
  } catch (err) {
    handleTaskServiceError(err, res, next);
  }
}
