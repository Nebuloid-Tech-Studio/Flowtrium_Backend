// Regression: rejecting a design must return its parent task for revision, unless another design is still awaiting a
// decision. Before the fix the task stayed "Under Review" with 80% progress after a design was rejected.

jest.mock('../config/database', () => ({ __esModule: true, default: { transaction: jest.fn() } }));
jest.mock('../models/task.model', () => ({ Task: { findOne: jest.fn() } }));
jest.mock('../models/task-deliverable.model', () => ({ TaskDeliverable: { findOne: jest.fn(), count: jest.fn() } }));
jest.mock('../models/task-deliverable-version.model', () => ({ TaskDeliverableVersion: { findOne: jest.fn() } }));
jest.mock('../models/user.model', () => ({ User: {} }));
jest.mock('../models/task-comment.model', () => ({ TaskComment: { create: jest.fn() } }));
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
import { TaskComment } from '../models/task-comment.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { DeliverableApprovalState, TaskActivityAction } from '../types';
import { createActivityLog, getAssignedStatus, getUnderReviewStatus } from '../services/task-activity.service';
import { returnTaskForRevision } from '../services/task-deliverable.service';

const ORG = 'org-1';
const TASK = 'task-1';
const USER = 7;
const UNDER_REVIEW = { id: 11, name: 'Under Review' };
const ASSIGNED = { id: 3, name: 'Assigned' };

const tx = { LOCK: { UPDATE: 'UPDATE' } } as any;

function taskRow(statusId: number) {
  return { statusId, update: jest.fn(async (values: { statusId: number }) => { taskRow.lastStatus = values.statusId; }) } as any;
}
taskRow.lastStatus = null as number | null;

function run(reason: string | null = 'Please fix the logo') {
  return returnTaskForRevision(ORG, TASK, USER, 'deliverable-1', 'version-2', 2, reason, tx);
}

describe('design rejection returns the parent task for revision', () => {
  let row: ReturnType<typeof taskRow>;

  beforeEach(() => {
    jest.clearAllMocks();
    taskRow.lastStatus = null;
    (getUnderReviewStatus as jest.Mock).mockResolvedValue(UNDER_REVIEW);
    (getAssignedStatus as jest.Mock).mockResolvedValue(ASSIGNED);
  });

  function setTask(statusId: number) {
    row = taskRow(statusId);
    (Task.findOne as unknown as jest.Mock).mockResolvedValue(row);
  }

  it('moves an Under Review task to Assigned when no other design is pending, and logs it as a revision', async () => {
    setTask(UNDER_REVIEW.id);
    (TaskDeliverable.count as unknown as jest.Mock).mockResolvedValue(0);

    await run();

    expect(Task.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: TASK, organizationId: ORG }, transaction: tx }));
    expect(TaskDeliverable.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ taskId: TASK, requiresApproval: true, approvalStatus: DeliverableApprovalState.PENDING_APPROVAL }),
      }),
    );
    expect(taskRow.lastStatus).toBe(ASSIGNED.id);
    expect(createActivityLog).toHaveBeenCalledTimes(1);
    const [, , actor, action, details] = (createActivityLog as jest.Mock).mock.calls[0];
    expect(actor).toBe(USER);
    expect(action).toBe(TaskActivityAction.STATUS_CHANGED);
    // The same REJECTED transition as a task-level rejection, so the timeline and approval rules read it as a return.
    expect(details).toMatchObject({ transition: 'REJECTED', reason: 'Please fix the logo', source: 'DESIGN', versionNumber: 2 });
    expect(TaskComment.create).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG, taskId: TASK, userId: USER, comment: 'Please fix the logo' }),
      expect.objectContaining({ transaction: tx }),
    );
  });

  it('leaves the task Under Review while another design still awaits a decision', async () => {
    setTask(UNDER_REVIEW.id);
    (TaskDeliverable.count as unknown as jest.Mock).mockResolvedValue(1);

    await run();

    expect(taskRow.lastStatus).toBeNull();
    expect(createActivityLog).not.toHaveBeenCalled();
  });

  it('does nothing to a task that is not under review (already sent back or completed)', async () => {
    setTask(ASSIGNED.id);

    await run();

    expect(TaskDeliverable.count).not.toHaveBeenCalled();
    expect(taskRow.lastStatus).toBeNull();
    expect(createActivityLog).not.toHaveBeenCalled();
  });

  it('does nothing when the task no longer exists', async () => {
    (Task.findOne as unknown as jest.Mock).mockResolvedValue(null);

    await expect(run()).resolves.toBeUndefined();
    expect(createActivityLog).not.toHaveBeenCalled();
  });
});
