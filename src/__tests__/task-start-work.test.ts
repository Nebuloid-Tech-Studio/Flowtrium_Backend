import {
  START_WORK_NOT_ASSIGNEE,
  canOfferStartWork,
  isStartingWork,
  startWorkRefusal,
} from '../services/task-status-rules';

/** Starting work is the assignee's act. These are the production predicates the write paths and the button both use. */
describe('starting work belongs to the assignee', () => {
  it('refuses a non-assignee who moves work into progress, whatever their management role', () => {
    // Owner, Manager, co-manager, project member and assigner all reach this with isAssignee false.
    for (const from of ['Assigned', 'Pending', 'Revision Required']) {
      expect(startWorkRefusal({ isAssignee: false, currentName: from, targetName: 'In Progress' })).toBe(
        START_WORK_NOT_ASSIGNEE,
      );
    }
  });

  it('lets the actual assignee move their work into progress', () => {
    expect(startWorkRefusal({ isAssignee: true, currentName: 'Assigned', targetName: 'In Progress' })).toBeNull();
    expect(startWorkRefusal({ isAssignee: true, currentName: 'Revision Required', targetName: 'In Progress' })).toBeNull();
  });

  it('is not a start when the work is already in progress, so re-saving a form is not refused', () => {
    expect(isStartingWork('In Progress', 'In Progress')).toBe(false);
    expect(startWorkRefusal({ isAssignee: false, currentName: 'In Progress', targetName: 'In Progress' })).toBeNull();
  });

  it('does not touch other status moves (those keep their own rules)', () => {
    expect(startWorkRefusal({ isAssignee: false, currentName: 'In Progress', targetName: 'Assigned' })).toBeNull();
  });
});

describe('the Start work button is offered only when the server would allow it', () => {
  const base = { isAssignee: true, currentName: 'Assigned', currentCompleted: false, projectCompleted: false };

  it('is offered to the assignee on work waiting to start, or to resume after a send-back', () => {
    expect(canOfferStartWork(base)).toBe(true);
    expect(canOfferStartWork({ ...base, currentName: 'Pending' })).toBe(true);
    expect(canOfferStartWork({ ...base, currentName: 'Revision Required' })).toBe(true);
  });

  it('is never offered to someone who is not the assignee, even if they manage the task', () => {
    expect(canOfferStartWork({ ...base, isAssignee: false })).toBe(false);
  });

  it('is never offered on work that is already in progress, under review or completed', () => {
    expect(canOfferStartWork({ ...base, currentName: 'In Progress' })).toBe(false);
    expect(canOfferStartWork({ ...base, currentName: 'Under Review' })).toBe(false);
    expect(canOfferStartWork({ ...base, currentName: 'Done', currentCompleted: true })).toBe(false);
  });

  it('is not offered in a completed or archived project', () => {
    expect(canOfferStartWork({ ...base, projectCompleted: true })).toBe(false);
    expect(canOfferStartWork({ ...base, projectArchived: true })).toBe(false);
  });
});
