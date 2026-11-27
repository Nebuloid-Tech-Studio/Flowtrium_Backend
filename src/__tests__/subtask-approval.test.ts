// Regression: a subtask design awaiting approval must stay under review, so the Owner, the employee who delegated the
// subtask and the project manager can act on it. A generic subtask edit must not remove Under Review. Stuck subtasks are
// repairable only when their submission is still the current review. Unrelated employees and the submitter cannot approve.

jest.mock('../config/database', () => ({ __esModule: true, default: { transaction: jest.fn() } }));
jest.mock('../models/project.model', () => ({ Project: {} }));
jest.mock('../models/project-status.model', () => ({ ProjectStatus: {} }));
jest.mock('../models/project-member.model', () => ({ ProjectMember: { findOne: jest.fn() } }));
jest.mock('../models/task.model', () => ({ Task: { findOne: jest.fn() } }));
jest.mock('../models/task-member.model', () => ({ TaskMember: { findOne: jest.fn() } }));
jest.mock('../models/user.model', () => ({ User: { findAll: jest.fn() } }));
jest.mock('../models/role.model', () => ({ Role: {} }));
jest.mock('../services/project-co-manager.service', () => ({
  coManagedProjectIds: jest.fn(async () => []),
  coManagerPermissionsFor: jest.fn(async () => null),
}));

import { Role } from '../types';
import { ProjectMemberRole, TaskAuthorizationService } from '../services/task-authorization.service';
import { subtaskStatusEditAllowed } from '../services/subtask-review-status';
import { classifySubtaskReviewRepair, type SubtaskReviewFacts } from '../services/subtask-review-repair-classify';

const ORG = 'org-1';
const OWNER = 1;
const DELEGATOR = 4;
const MANAGER = 5;
const SUBMITTER = 12;
const UNRELATED = 99;

const UNDER_REVIEW_ID = 'status-review';
const IN_PROGRESS_ID = 'status-progress';

describe('a generic subtask edit cannot remove the review state', () => {
  it('blocks a stale status from moving an Under Review subtask out of review', () => {
    expect(
      subtaskStatusEditAllowed({
        currentStatusId: UNDER_REVIEW_ID,
        currentStatusName: 'Under Review',
        requestedStatusId: IN_PROGRESS_ID,
        completionRequested: false,
      }),
    ).toBe(false);
  });

  it('keeps a subtask whose form resends its current Under Review status', () => {
    expect(
      subtaskStatusEditAllowed({
        currentStatusId: UNDER_REVIEW_ID,
        currentStatusName: 'Under Review',
        requestedStatusId: UNDER_REVIEW_ID,
        completionRequested: false,
      }),
    ).toBe(true);
  });

  it('still allows ordinary status changes on a subtask that is not under review', () => {
    expect(
      subtaskStatusEditAllowed({
        currentStatusId: IN_PROGRESS_ID,
        currentStatusName: 'In progress',
        requestedStatusId: UNDER_REVIEW_ID,
        completionRequested: false,
      }),
    ).toBe(true);
  });

  it('leaves completion to the completed flag', () => {
    expect(
      subtaskStatusEditAllowed({
        currentStatusId: UNDER_REVIEW_ID,
        currentStatusName: 'Under Review',
        requestedStatusId: IN_PROGRESS_ID,
        completionRequested: true,
      }),
    ).toBe(true);
  });
});

describe('repairing a subtask whose design is still awaiting approval', () => {
  const submitted = new Date('2026-11-20T10:00:00.000Z');
  const decided = new Date('2026-11-21T10:00:00.000Z');

  function facts(overrides: Partial<SubtaskReviewFacts> = {}): SubtaskReviewFacts {
    return {
      isSubtask: true,
      completed: false,
      underReview: false,
      pendingDesignCount: 1,
      lastSubmittedAt: submitted,
      lastDecisionAt: null,
      ...overrides,
    };
  }

  it('restores a subtask whose submitted design was left without its review state', () => {
    expect(classifySubtaskReviewRepair(facts())).toEqual({ repair: true });
  });

  it('leaves a subtask that is already under review alone', () => {
    expect(classifySubtaskReviewRepair(facts({ underReview: true }))).toEqual({ repair: false, reason: 'ALREADY_UNDER_REVIEW' });
  });

  it('leaves a subtask alone once it has been decided since it was submitted', () => {
    expect(classifySubtaskReviewRepair(facts({ lastDecisionAt: decided }))).toEqual({
      repair: false,
      reason: 'DECIDED_SINCE_SUBMISSION',
    });
  });

  it('never touches a parent task, a completed subtask, or a subtask with nothing awaiting approval', () => {
    expect(classifySubtaskReviewRepair(facts({ isSubtask: false }))).toEqual({ repair: false, reason: 'NOT_A_SUBTASK' });
    expect(classifySubtaskReviewRepair(facts({ completed: true }))).toEqual({ repair: false, reason: 'COMPLETED' });
    expect(classifySubtaskReviewRepair(facts({ pendingDesignCount: 0 }))).toEqual({ repair: false, reason: 'NO_PENDING_DESIGN' });
  });

  it('does nothing to a subtask that was never submitted for review', () => {
    expect(classifySubtaskReviewRepair(facts({ lastSubmittedAt: null }))).toEqual({ repair: false, reason: 'NEVER_SUBMITTED' });
  });
});

describe('who may approve a subtask design', () => {
  const auth = new TaskAuthorizationService();

  function ctx(userId: number, overrides: Record<string, unknown> = {}) {
    return {
      userRole: Role.EMPLOYEE,
      userId,
      organizationId: ORG,
      project: null,
      task: { parentTaskId: 'parent-1' } as any,
      projectRole: null,
      isProjectMember: true,
      isTaskMember: true,
      isAssignee: false,
      assignedById: DELEGATOR,
      assignerIsOwner: false,
      projectCompleted: false,
      coManager: null,
      ...overrides,
    } as any;
  }

  it('lets the Owner approve a subtask design', () => {
    expect(auth.canApproveStage(ctx(OWNER, { userRole: Role.OWNER, assignedById: DELEGATOR }), 'manager')).toBe(true);
  });

  it('lets the employee who delegated the subtask approve its design', () => {
    expect(auth.canApproveStage(ctx(DELEGATOR, { assignedById: DELEGATOR }), 'manager')).toBe(true);
  });

  it('lets the project manager approve a subtask design', () => {
    expect(auth.canApproveStage(ctx(MANAGER, { projectRole: ProjectMemberRole.MANAGER, assignedById: DELEGATOR }), 'manager')).toBe(true);
  });

  it('does not let an unrelated employee approve a subtask design', () => {
    expect(auth.canApproveStage(ctx(UNRELATED), 'manager')).toBe(false);
  });

  it('does not let the submitter approve their own design through the stage rule', () => {
    expect(auth.canApproveStage(ctx(SUBMITTER, { isAssignee: true, assignedById: DELEGATOR }), 'manager')).toBe(false);
  });
});
