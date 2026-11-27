// Regression: tasks left Under Review by a design rejection made before the synchronization fix are returned for revision
// by a one-off repair. Legitimate resubmissions and tasks with other pending decisions are never touched.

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
import { TaskComment } from '../models/task-comment.model';
import { TaskDeliverable } from '../models/task-deliverable.model';
import { TaskDeliverableVersion } from '../models/task-deliverable-version.model';
import { DeliverableApprovalState, TaskActivityAction } from '../types';
import { createActivityLog, getAssignedStatus, getUnderReviewStatus } from '../services/task-activity.service';
import { returnTaskForRevision } from '../services/task-deliverable.service';
import { classifyStuckRevision, type StuckRevisionFacts } from '../services/task-revision-classify';

const ORG = 'org-1';
const TASK = 'task-1';
const REVIEWER = 9;
const UNDER_REVIEW = { id: 11, name: 'Under Review' };
const ASSIGNED = { id: 3, name: 'Assigned' };
const tx = { LOCK: { UPDATE: 'UPDATE' } } as any;

const submittedAt = new Date('2026-11-20T10:00:00.000Z');
const decidedAt = new Date('2026-11-21T10:00:00.000Z');

function facts(overrides: Partial<StuckRevisionFacts> = {}): StuckRevisionFacts {
  return {
    underReview: true,
    completed: false,
    awaitingCount: 0,
    blocking: { status: DeliverableApprovalState.REJECTED, decidedAt },
    lastSubmittedAt: submittedAt,
    reviewerId: REVIEWER,
    ...overrides,
  };
}

describe('historical repair: which stuck tasks are returned for revision', () => {
  it('repairs a task still under review after a design was rejected, with nothing else pending', () => {
    expect(classifyStuckRevision(facts())).toEqual({ repair: true });
  });

  it('repairs a task whose design was sent back for changes', () => {
    const decision = classifyStuckRevision(facts({ blocking: { status: DeliverableApprovalState.CHANGES_REQUESTED, decidedAt } }));
    expect(decision).toEqual({ repair: true });
  });

  it('leaves a legitimately resubmitted task alone: the assignee submitted after the rejection', () => {
    const resubmitted = new Date('2026-11-22T09:00:00.000Z');
    expect(classifyStuckRevision(facts({ lastSubmittedAt: resubmitted }))).toEqual({
      repair: false,
      reason: 'RESUBMITTED_AFTER_DECISION',
    });
  });

  it('still repairs a task that was submitted only before the rejection', () => {
    expect(classifyStuckRevision(facts({ lastSubmittedAt: new Date('2026-11-19T09:00:00.000Z') }))).toEqual({ repair: true });
  });

  it('leaves a task alone while another design still awaits a decision', () => {
    expect(classifyStuckRevision(facts({ awaitingCount: 1 }))).toEqual({ repair: false, reason: 'AWAITING_DECISION' });
  });

  it('leaves a task alone when it is not under review, or is completed', () => {
    expect(classifyStuckRevision(facts({ underReview: false }))).toEqual({ repair: false, reason: 'NOT_UNDER_REVIEW' });
    expect(classifyStuckRevision(facts({ completed: true }))).toEqual({ repair: false, reason: 'COMPLETED' });
  });

  it('leaves a task alone when no design needs revision', () => {
    expect(classifyStuckRevision(facts({ blocking: null }))).toEqual({ repair: false, reason: 'NO_REVISION_NEEDED' });
  });

  it('refuses to guess when the decision time or the reviewer is unknown', () => {
    expect(classifyStuckRevision(facts({ blocking: { status: DeliverableApprovalState.REJECTED, decidedAt: null } }))).toEqual({
      repair: false,
      reason: 'DECISION_TIME_UNKNOWN',
    });
    expect(classifyStuckRevision(facts({ reviewerId: null }))).toEqual({ repair: false, reason: 'REVIEWER_UNKNOWN' });
  });
});

describe('historical repair: the revision helper in repair mode', () => {
  const taskRow = (statusId: number) => {
    const row = {
      statusId,
      update: jest.fn(async (values: { statusId: number }) => {
        row.statusId = values.statusId;
      }),
    } as any;
    return row;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (getUnderReviewStatus as jest.Mock).mockResolvedValue(UNDER_REVIEW);
    (getAssignedStatus as jest.Mock).mockResolvedValue(ASSIGNED);
    (TaskDeliverable.count as unknown as jest.Mock).mockResolvedValue(0);
    (TaskDeliverable.findOne as unknown as jest.Mock).mockResolvedValue({
      id: 'deliverable-1',
      approvalStatus: DeliverableApprovalState.REJECTED,
      latestVersionNumber: 2,
    });
    (TaskDeliverableVersion.findOne as unknown as jest.Mock).mockResolvedValue({
      id: 'version-2',
      decisionComment: 'Please fix the logo',
    });
  });

  it('returns the task, attributes it to the reviewer, marks it as a repair, and adds no second comment', async () => {
    const row = taskRow(UNDER_REVIEW.id);
    (Task.findOne as unknown as jest.Mock).mockResolvedValue(row);

    await returnTaskForRevision(ORG, TASK, REVIEWER, tx, { repair: true });

    expect(row.statusId).toBe(ASSIGNED.id);
    const [, , actor, action, details] = (createActivityLog as jest.Mock).mock.calls[0];
    expect(actor).toBe(REVIEWER);
    expect(action).toBe(TaskActivityAction.STATUS_CHANGED);
    expect(details).toMatchObject({ transition: 'REJECTED', repair: true, reason: 'Please fix the logo' });
    // The reason already lives on the design and in the log, so a repair must not duplicate it as a comment.
    expect(TaskComment.create).not.toHaveBeenCalled();
  });

  it('is idempotent: a second run on the same task changes nothing', async () => {
    const row = taskRow(UNDER_REVIEW.id);
    (Task.findOne as unknown as jest.Mock).mockResolvedValue(row);

    await returnTaskForRevision(ORG, TASK, REVIEWER, tx, { repair: true });
    await returnTaskForRevision(ORG, TASK, REVIEWER, tx, { repair: true });

    expect(row.update).toHaveBeenCalledTimes(1);
    expect(createActivityLog).toHaveBeenCalledTimes(1);
  });

  it('keeps the live behaviour unchanged when repair is not requested: a live rejection still adds its comment', async () => {
    const row = taskRow(UNDER_REVIEW.id);
    (Task.findOne as unknown as jest.Mock).mockResolvedValue(row);

    await returnTaskForRevision(ORG, TASK, REVIEWER, tx);

    expect(TaskComment.create).toHaveBeenCalledTimes(1);
    const [, , , , details] = (createActivityLog as jest.Mock).mock.calls[0];
    expect(details).toMatchObject({ repair: false });
  });
});
