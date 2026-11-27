// Who may decide a submitted design. A design is decidable only while its task is in an active review round, and each
// version says whether this viewer may decide it, using the rule the decision endpoint enforces.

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
import { canDecideDesignVersion, type DesignDecisionFacts } from '../services/design-decision-rights';

const ORG = 'org-1';
const OWNER = 1;
const DELEGATOR = 4;
const PROJECT_MANAGER = 5;
const RECIPIENT = 12;
const UNRELATED = 99;

const pendingLatest: DesignDecisionFacts = {
  requiresApproval: true,
  pending: true,
  latest: true,
  inReviewRound: true,
  canApproveStage: true,
  isAssignee: false,
  isOwner: false,
  isUploader: false,
};

describe('a version is decidable on its own approval state', () => {
  it('lets an approver decide a pending latest version in an active review round', () => {
    expect(canDecideDesignVersion(pendingLatest)).toBe(true);
  });

  it('offers nothing outside a review round, even to the Owner', () => {
    expect(canDecideDesignVersion({ ...pendingLatest, inReviewRound: false })).toBe(false);
    expect(canDecideDesignVersion({ ...pendingLatest, inReviewRound: false, isOwner: true })).toBe(false);
  });

  it('never decides an approved, rejected or superseded version', () => {
    expect(canDecideDesignVersion({ ...pendingLatest, pending: false })).toBe(false);
    expect(canDecideDesignVersion({ ...pendingLatest, latest: false })).toBe(false);
  });

  it('never decides a deliverable that does not require approval', () => {
    expect(canDecideDesignVersion({ ...pendingLatest, requiresApproval: false })).toBe(false);
  });

  it('keeps the rule for the assignee and the uploader: neither decides their own design unless they are the Owner', () => {
    expect(canDecideDesignVersion({ ...pendingLatest, isAssignee: true })).toBe(false);
    expect(canDecideDesignVersion({ ...pendingLatest, isUploader: true })).toBe(false);
    expect(canDecideDesignVersion({ ...pendingLatest, isAssignee: true, isOwner: true, isUploader: true })).toBe(true);
  });

  it('refuses anyone who may not approve at the stage', () => {
    expect(canDecideDesignVersion({ ...pendingLatest, canApproveStage: false })).toBe(false);
  });
});

describe('the reported scenario: an employee delegates a subtask, the recipient submits a design, reviewers decide', () => {
  const auth = new TaskAuthorizationService();

  // The subtask was created by DELEGATOR, assigned to RECIPIENT, and the design is pending. The subtask itself is Pending,
  // with no task-level review, exactly as in production.
  function reviewer(userId: number, extra: Record<string, unknown> = {}) {
    return {
      userRole: Role.EMPLOYEE,
      userId,
      organizationId: ORG,
      project: null,
      task: { parentTaskId: 'parent-1', assigneeId: RECIPIENT } as any,
      projectRole: null,
      isProjectMember: true,
      isTaskMember: false,
      isAssignee: false,
      assignedById: DELEGATOR,
      assignerIsOwner: false,
      projectCompleted: false,
      coManager: null,
      ...extra,
    } as any;
  }

  function canDecide(ctxUser: any, uploader: number) {
    const stage = auth.canApproveStage(ctxUser, 'manager');
    return canDecideDesignVersion({
      requiresApproval: true,
      pending: true,
      latest: true,
      inReviewRound: true,
      canApproveStage: stage,
      isAssignee: !!ctxUser.isAssignee,
      isOwner: ctxUser.userRole === Role.OWNER,
      isUploader: uploader === ctxUser.userId,
    });
  }

  it('lets the Owner approve, reject or request changes', () => {
    expect(canDecide(reviewer(OWNER, { userRole: Role.OWNER }), RECIPIENT)).toBe(true);
  });

  it('lets the employee who delegated the subtask decide its design', () => {
    expect(canDecide(reviewer(DELEGATOR), RECIPIENT)).toBe(true);
  });

  it('lets the project manager decide the design', () => {
    expect(canDecide(reviewer(PROJECT_MANAGER, { projectRole: ProjectMemberRole.MANAGER }), RECIPIENT)).toBe(true);
  });

  it('does not let the recipient decide their own design', () => {
    expect(canDecide(reviewer(RECIPIENT, { isAssignee: true }), RECIPIENT)).toBe(false);
  });

  it('does not let an unrelated employee decide the design', () => {
    expect(canDecide(reviewer(UNRELATED), RECIPIENT)).toBe(false);
  });
});

describe('resubmission after rejection, and the parent task', () => {
  it('stops offering the rejected version and offers the new pending version', () => {
    const rejected = { ...pendingLatest, pending: false };
    const resubmitted = { ...pendingLatest, latest: true };
    expect(canDecideDesignVersion(rejected)).toBe(false);
    expect(canDecideDesignVersion(resubmitted)).toBe(true);
  });

  it('applies the same rule to a parent task design', () => {
    expect(canDecideDesignVersion({ ...pendingLatest, isAssignee: false })).toBe(true);
  });
});
