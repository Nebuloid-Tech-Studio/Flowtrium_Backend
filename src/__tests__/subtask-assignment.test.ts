// Regression: assigning or reassigning a subtask must tell the new assignee, with a link that opens the subtask itself,
// and must end the previous assignee's access. Unrelated edits send nothing. Other employees gain no access to the parent
// task or to subtasks that are not theirs.

jest.mock('../config/database', () => ({ __esModule: true, default: { transaction: jest.fn() } }));
jest.mock('../models/task.model', () => ({ Task: { findOne: jest.fn(), findAll: jest.fn() } }));
jest.mock('../models/task-member.model', () => ({ TaskMember: { destroy: jest.fn(), findOne: jest.fn() } }));
jest.mock('../models/project.model', () => ({ Project: {} }));
jest.mock('../models/project-status.model', () => ({ ProjectStatus: {} }));
jest.mock('../models/project-member.model', () => ({ ProjectMember: { findOne: jest.fn() } }));
jest.mock('../models/user.model', () => ({ User: { findAll: jest.fn(), findOne: jest.fn(async () => ({ name: 'Rahul' })) } }));
jest.mock('../models/role.model', () => ({ Role: {} }));
jest.mock('../models/task-status.model', () => ({ TaskStatus: {} }));
jest.mock('../models/notification.model', () => ({ Notification: { findAndCountAll: jest.fn(), count: jest.fn() } }));
jest.mock('../models/organization.model', () => ({ OrganizationSetting: {} }));
jest.mock('../models/user-preference.model', () => ({ UserPreference: { findAll: jest.fn() } }));
jest.mock('../services/notification-access', () => ({
  accessChecker: () => ({
    check: async () => ({ readable: true, linksProject: true }),
    mayReviewDesigns: async () => false,
  }),
}));
jest.mock('../services/notification.service', () => {
  const actual = jest.requireActual('../services/notification.service');
  return { ...actual, notify: jest.fn(), mutedRecipients: jest.fn(async () => new Set()) };
});
jest.mock('../services/project-co-manager.service', () => ({
  coManagedProjectIds: jest.fn(async () => []),
  coManagerPermissionsFor: jest.fn(async () => null),
}));

import { Task } from '../models/task.model';
import { Op } from 'sequelize';
import { Notification } from '../models/notification.model';
import { User } from '../models/user.model';
import { notify } from '../services/notification.service';
import { notifySubtaskAssigned } from '../services/task-notifications.service';
import { listNotifications } from '../services/notification.service';
import { subtaskAssignmentChange } from '../services/subtask-assignment-change';
import { TaskAuthorizationService } from '../services/task-authorization.service';
import { Role as RoleEnum } from '../types';

const ORG = 'org-1';
const SUBTASK = 'subtask-1';
const PARENT = 'parent-1';
const ASSIGNER = 4;
const NEW_ASSIGNEE = 12;
const OLD_ASSIGNEE = 7;

describe('subtask assignment changes', () => {
  it('tells a new assignee and releases nobody on a first assignment', () => {
    expect(subtaskAssignmentChange(null, NEW_ASSIGNEE)).toEqual({ notifyUserId: NEW_ASSIGNEE, releaseUserId: null });
  });

  it('tells the new assignee and releases the previous one on reassignment', () => {
    expect(subtaskAssignmentChange(OLD_ASSIGNEE, NEW_ASSIGNEE)).toEqual({
      notifyUserId: NEW_ASSIGNEE,
      releaseUserId: OLD_ASSIGNEE,
    });
  });

  it('releases the previous assignee on unassignment and notifies nobody', () => {
    expect(subtaskAssignmentChange(OLD_ASSIGNEE, null)).toEqual({ notifyUserId: null, releaseUserId: OLD_ASSIGNEE });
  });

  it('sends nothing for an unrelated edit, or when the same person is kept', () => {
    expect(subtaskAssignmentChange(OLD_ASSIGNEE, undefined)).toEqual({ notifyUserId: null, releaseUserId: null });
    expect(subtaskAssignmentChange(OLD_ASSIGNEE, OLD_ASSIGNEE)).toEqual({ notifyUserId: null, releaseUserId: null });
  });
});

describe('the assignment notification', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('is addressed to the new assignee and links to the subtask itself, with its parent and project', async () => {
    (Task.findOne as unknown as jest.Mock)
      .mockResolvedValueOnce({
        id: SUBTASK,
        title: 'Draft the brief',
        projectId: 'project-1',
        parentTaskId: PARENT,
        project: { name: 'Launch' },
      })
      .mockResolvedValueOnce({ id: PARENT, title: 'Launch plan' });

    await notifySubtaskAssigned(ORG, SUBTASK, NEW_ASSIGNEE, ASSIGNER);

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      organizationId: ORG,
      recipients: [NEW_ASSIGNEE],
      actorId: ASSIGNER,
      type: 'TASK_ASSIGNED',
      title: 'Subtask Assigned',
      message: 'Rahul assigned you the subtask "Draft the brief" under "Launch plan" in the "Launch" project.',
      taskId: SUBTASK,
      projectId: 'project-1',
    });
  });

  it('sends nothing when the subtask is not a subtask of this organization', async () => {
    (Task.findOne as unknown as jest.Mock).mockResolvedValueOnce(null);
    await notifySubtaskAssigned(ORG, SUBTASK, NEW_ASSIGNEE, ASSIGNER);
    expect(notify).not.toHaveBeenCalled();
  });

  it('is found by the subtask id only within its own organization', async () => {
    (Task.findOne as unknown as jest.Mock).mockResolvedValueOnce(null);
    await notifySubtaskAssigned(ORG, SUBTASK, NEW_ASSIGNEE, ASSIGNER);
    expect((Task.findOne as unknown as jest.Mock).mock.calls[0][0].where).toMatchObject({ id: SUBTASK, organizationId: ORG });
  });
});

describe('the notifications list routes a subtask to its parent', () => {
  it('gives subtask notifications their parent and leaves task notifications without one', async () => {
    (Notification.findAndCountAll as unknown as jest.Mock).mockResolvedValueOnce({
      count: 2,
      rows: [
        { id: 'n1', type: 'TASK_ASSIGNED', title: 'a', message: null, taskId: SUBTASK, projectId: 'p', actorId: ASSIGNER, readAt: null, createdAt: new Date() },
        { id: 'n2', type: 'TASK_ASSIGNED', title: 'b', message: null, taskId: 'plain-task', projectId: 'p', actorId: ASSIGNER, readAt: null, createdAt: new Date() },
      ],
    });
    (Notification.count as unknown as jest.Mock).mockResolvedValueOnce(2);
    (User.findAll as unknown as jest.Mock).mockResolvedValueOnce([{ id: ASSIGNER, name: 'Asha' }]);
    (Task.findAll as unknown as jest.Mock).mockResolvedValueOnce([{ id: SUBTASK, parentTaskId: PARENT }]);

    const page = await listNotifications(NEW_ASSIGNEE, 1, 20, false, { organizationId: ORG, role: 'EMPLOYEE' });

    expect(page.notifications[0]).toMatchObject({ taskId: SUBTASK, parentTaskId: PARENT, actorName: 'Asha' });
    expect(page.notifications[1]).toMatchObject({ taskId: 'plain-task', parentTaskId: null });
    // Only subtasks are looked up, so a task notification never triggers a parent lookup.
    expect((Task.findAll as unknown as jest.Mock).mock.calls[0][0].where.parentTaskId).toEqual({ [Op.ne]: null });
  });
});

describe('access to an assigned subtask, without access to its parent or to others', () => {
  const auth = new TaskAuthorizationService();
  const base = {
    userRole: RoleEnum.EMPLOYEE,
    organizationId: ORG,
    project: null,
    projectRole: null,
    isProjectMember: false,
    isTaskMember: false,
    isAssignee: false,
    assignedById: null,
    assignerIsOwner: false,
  };

  it('lets the assignee of a subtask view it', () => {
    const ctx = { ...base, userId: NEW_ASSIGNEE, task: { parentTaskId: PARENT } as any, isAssignee: true };
    expect(auth.canViewTask(ctx as any)).toBe(true);
  });

  it('does not let the assignee of a subtask view the parent task', () => {
    const ctx = { ...base, userId: NEW_ASSIGNEE, task: { parentTaskId: null } as any, isAssignee: false };
    expect(auth.canViewTask(ctx as any)).toBe(false);
  });

  it('does not let an unrelated employee view someone else\'s subtask', () => {
    const ctx = { ...base, userId: 99, task: { parentTaskId: PARENT } as any };
    expect(auth.canViewTask(ctx as any)).toBe(false);
  });

  it('ends the previous assignee\'s view of a subtask on reassignment, once their membership is released', () => {
    // The previous assignee is no longer the assignee, and their membership is released by the change.
    const ctx = { ...base, userId: OLD_ASSIGNEE, task: { parentTaskId: PARENT } as any, isAssignee: false, isTaskMember: false };
    expect(auth.canViewTask(ctx as any)).toBe(false);
  });
});

