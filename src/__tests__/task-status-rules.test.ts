// What a plain edit (form, checkbox, progress, direct API call) may do to a task or subtask status.

import {
  COMPLETE_NEEDS_APPROVAL,
  COMPLETE_NEEDS_DESIGN_APPROVAL,
  LEAVE_REVIEW_BLOCKED,
  REOPEN_REQUIRED,
  STATUS_REVIEW_BLOCKED,
  completionRefusal,
  statusChangeRefusal,
  type ReviewRequirementFacts,
} from '../services/task-status-rules';
import { isRevisionState } from '../services/task-revision-state';

jest.mock('../config/database', () => ({ __esModule: true, default: { query: jest.fn() } }));

const open: ReviewRequirementFacts = {
  currentName: 'In Progress',
  currentCompleted: false,
  reviewPhase: 'none',
  requiredDesigns: 0,
};
const toCompleted = { targetName: 'Completed', targetCompleted: true };

describe('completing by a plain edit', () => {
  it('is allowed where nothing needs approval', () => {
    expect(completionRefusal(open)).toBeNull();
    expect(statusChangeRefusal({ ...open, ...toCompleted })).toBeNull();
  });

  it('is refused while a design needs approval', () => {
    expect(completionRefusal({ ...open, requiredDesigns: 1 })).toBe(COMPLETE_NEEDS_DESIGN_APPROVAL);
  });

  it('is refused under review, and after a review that has not been approved', () => {
    expect(completionRefusal({ ...open, currentName: 'Under Review' })).toBe(COMPLETE_NEEDS_APPROVAL);
    expect(completionRefusal({ ...open, reviewPhase: 'in_review' })).toBe(COMPLETE_NEEDS_APPROVAL);
    expect(completionRefusal({ ...open, currentName: 'Assigned', reviewPhase: 'revision' })).toBe(
      COMPLETE_NEEDS_APPROVAL,
    );
  });
});

describe('review status integrity', () => {
  it('never moves into review', () => {
    for (const targetName of ['Under Review', 'Revision Required']) {
      expect(statusChangeRefusal({ ...open, targetName, targetCompleted: false })).toBe(STATUS_REVIEW_BLOCKED);
    }
  });

  it('never moves out of review', () => {
    const underReview = { ...open, currentName: 'Under Review', reviewPhase: 'in_review' as const };
    expect(statusChangeRefusal({ ...underReview, targetName: 'In Progress', targetCompleted: false })).toBe(
      LEAVE_REVIEW_BLOCKED,
    );
    expect(statusChangeRefusal({ ...underReview, ...toCompleted })).toBe(COMPLETE_NEEDS_APPROVAL);
  });

  it('reopens reviewed work only through Reopen', () => {
    const done = { ...open, currentName: 'Completed', currentCompleted: true };
    const back = { targetName: 'In Progress', targetCompleted: false };
    expect(statusChangeRefusal({ ...done, reviewPhase: 'completed', ...back })).toBe(REOPEN_REQUIRED);
    expect(statusChangeRefusal({ ...done, requiredDesigns: 1, ...back })).toBe(REOPEN_REQUIRED);
    expect(statusChangeRefusal({ ...done, ...back })).toBeNull();
  });
});

describe('waiting for revision', () => {
  it('is an Assigned task whose last review step was a rejection', () => {
    expect(isRevisionState('Assigned', 'REJECTED')).toBe(true);
    expect(isRevisionState('Revision Required', null)).toBe(true);
    expect(isRevisionState('Assigned', null)).toBe(false);
    expect(isRevisionState('Assigned', 'SUBMITTED_FOR_REVIEW')).toBe(false);
    expect(isRevisionState('In Progress', 'REJECTED')).toBe(false);
  });
});
