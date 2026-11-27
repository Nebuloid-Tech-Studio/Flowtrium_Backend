// Regression: a design decision must keep the parent task in step with its designs. Rejecting or sending back a design
// returns a task that is under review to revision, unless another design still awaits a decision. The check runs after
// every decision, so an approval that completes the set after a rejection also returns the task.

jest.mock('../config/database', () => ({ __esModule: true, default: { transaction: jest.fn() } }));
jest.mock('../models/task.model', () => ({ Task: { findOne: jest.fn() } }));
jest.mock('../models/task-deliverable.model', () => ({ TaskDeliverable: { findOne: jest.fn(), count: jest.fn() } }));
jest.mock('../models/task-deliverable-version.model', () => ({ TaskDeliverableVersion: { findOne: jest.fn() } }));
jest.mock('../models/task-comment.model', () => ({ TaskComment: { create: jest.fn() } }));
jest.mock('../models/task-integration.model', () => ({ TaskIntegration: {} }));
jest.mock('../models/design-file-expiration.model', () => ({ DesignFileExpiration: {} }));
jest.mock('../models/user.model', () => ({ User: {} }));
jest.mock('../services/task-activity.service', () => ({
  createActivityLog: jest.fn(),
  getAssignedStatus: jest.fn(),
  getUnderReviewStatus: jest.fn(),
}));
jest.mock('../services/task-notifications.service', () => ({ notifyDesignDecision: jest.fn() }));
jest.mock('../services/storage.service', () => ({
  driveIdOf: jest.fn(),
  getStorageProvider: jest.fn(),
  getOrganizationStorageProvider: jest.fn(),
  generateStorageKey: jest.fn(),
}));
jest.mock('../services/google-drive-storage.provider', () => ({ GoogleDriveStorageProvider: class {} }));
jest.mock('../services/task-authorization.service', () => ({ TaskAuthorizationService: class {} }));

import { Task } from '../models/task.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { TaskComment } from '../models/task-comment.model';
import { DeliverableApprovalState, TaskActivityAction } from '../types';
import { createActivityLog, getAssignedStatus, getUnderReviewStatus } from '../services/task-activity.service';
import { returnTaskForRevision } from '../services/task-deliverable.service';

const ORG = 'org-1';
const TASK = 'task-1';
const USER = 7;
const UNDER_REVIEW = { id: 11, name: 'Under Review' };
const ASSIGNED = { id: 3, name: 'Assigned' };

const tx = { LOCK: { UPDATE: 'UPDATE' } } as any;

/** A task row that records the status it was moved to. */
function makeTask(statusId: number) {
  const moves: number[] = [];
  const row = {
    statusId,
    update: jest.fn(async (values: { statusId: number }) => {
      moves.push(values.statusId);
    }),
  } as any;
  return { row, moves };
}

function mockTask(statusId: number) {
  const made = makeTask(statusId);
  (Task.findOne as unknown as jest.Mock).mockResolvedValue(made.row);
  return made;
}

/** The count of designs still awaiting a decision. */
function awaiting(count: number) {
  (TaskDeliverable.count as unknown as jest.Mock).mockResolvedValue(count);
}

/** The most recently decided design that needs revision, with its latest version's comment. */
function blockingDesign(status: DeliverableApprovalState, comment: string | null) {
  (TaskDeliverable.findOne as unknown as jest.Mock).mockResolvedValue({
    id: 'deliverable-1',
    approvalStatus: status,
    latestVersionNumber: 2,
  });
  (TaskDeliverableVersion.findOne as unknown as jest.Mock).mockResolvedValue({
    id: 'version-2',
    decisionComment: comment,
  });
}

function noBlockingDesign() {
  (TaskDeliverable.findOne as unknown as jest.Mock).mockResolvedValue(null);
}

describe('design decisions keep the parent task in step', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getUnderReviewStatus as jest.Mock).mockResolvedValue(UNDER_REVIEW);
    (getAssignedStatus as jest.Mock).mockResolvedValue(ASSIGNED);
  });

  it('returns an Under Review task to Assigned when a design is rejected and nothing else awaits a decision', async () => {
    const { moves } = mockTask(UNDER_REVIEW.id);
    awaiting(0);
    blockingDesign(DeliverableApprovalState.REJECTED, 'Please fix the logo');

    await returnTaskForRevision(ORG, TASK, USER, tx);

    expect(moves).toEqual([ASSIGNED.id]);
    expect(createActivityLog).toHaveBeenCalledTimes(1);
    const [, , actor, action, details] = (createActivityLog as jest.Mock).mock.calls[0];
    expect(actor).toBe(USER);
    expect(action).toBe(TaskActivityAction.STATUS_CHANGED);
    // The same REJECTED transition as a task-level rejection, so the timeline and approval rules read it as a return.
    expect(details).toMatchObject({
      transition: 'REJECTED',
      reason: 'Please fix the logo',
      source: 'DESIGN',
      decision: DeliverableApprovalState.REJECTED,
      versionNumber: 2,
    });
    expect(TaskComment.create).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG, taskId: TASK, userId: USER, comment: 'Please fix the logo' }),
      expect.objectContaining({ transaction: tx }),
    );
  });

  it('treats a request for changes the same way, and does not change the task progress', async () => {
    const { row, moves } = mockTask(UNDER_REVIEW.id);
    awaiting(0);
    blockingDesign(DeliverableApprovalState.CHANGES_REQUESTED, 'Tighten the spacing');

    await returnTaskForRevision(ORG, TASK, USER, tx);

    expect(moves).toEqual([ASSIGNED.id]);
    const [, , , , details] = (createActivityLog as jest.Mock).mock.calls[0];
    expect(details).toMatchObject({ decision: DeliverableApprovalState.CHANGES_REQUESTED, reason: 'Tighten the spacing' });
    // Only the status moved: progress is written by nothing here, as in a task-level rejection.
    expect(Object.keys(row.update.mock.calls[0][0])).toEqual(['statusId', 'updatedBy']);
  });

  it('returns the task when the last decision is an approval that completes the set after a rejection', async () => {
    const { moves } = mockTask(UNDER_REVIEW.id);
    awaiting(0);
    // Design A was rejected earlier while design B was still pending, so the task stayed under review. B's approval is the
    // last decision: nothing awaits, and A still needs revision.
    blockingDesign(DeliverableApprovalState.REJECTED, 'Wrong colour');

    await returnTaskForRevision(ORG, TASK, USER, tx);

    expect(moves).toEqual([ASSIGNED.id]);
  });

  it('leaves the task under review while another design still awaits a decision', async () => {
    const { moves } = mockTask(UNDER_REVIEW.id);
    awaiting(1);

    await returnTaskForRevision(ORG, TASK, USER, tx);

    expect(moves).toEqual([]);
    expect(TaskDeliverable.findOne).not.toHaveBeenCalled();
    expect(createActivityLog).not.toHaveBeenCalled();
  });

  it('leaves the task alone when no design needs revision (the normal approval path)', async () => {
    const { moves } = mockTask(UNDER_REVIEW.id);
    awaiting(0);
    noBlockingDesign();

    await returnTaskForRevision(ORG, TASK, USER, tx);

    expect(moves).toEqual([]);
    expect(createActivityLog).not.toHaveBeenCalled();
  });

  it('does nothing to a task that is not under review (already sent back, or completed)', async () => {
    const { moves } = mockTask(ASSIGNED.id);

    await returnTaskForRevision(ORG, TASK, USER, tx);

    expect(moves).toEqual([]);
    expect(TaskDeliverable.count).not.toHaveBeenCalled();
    expect(createActivityLog).not.toHaveBeenCalled();
  });

  it('does nothing when the task no longer exists', async () => {
    (Task.findOne as unknown as jest.Mock).mockResolvedValue(null);

    await expect(returnTaskForRevision(ORG, TASK, USER, tx)).resolves.toBeUndefined();
    expect(createActivityLog).not.toHaveBeenCalled();
  });
});
